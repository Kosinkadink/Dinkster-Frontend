import { For, Show, createSignal, onCleanup, onMount } from 'solid-js'
import { CanvasCropOverlay, type CanvasCropBox } from './canvas-media.js'
import { ProductContextMenu, type ProductMenuItem } from './menu.js'

/** One region's pixel box. The caller retains its mask, score and other properties. */
export interface CanvasRegionBox extends CanvasCropBox { readonly label?: string | undefined }

/** Ordered boxes on a picture; only the picked box moves, every other drag draws. */
export function CanvasRegions(props: {
  frame: { readonly width: number; readonly height: number }
  boxes: readonly CanvasRegionBox[]
  color: string
  selected: number | undefined
  disabled?: boolean | undefined
  label: string
  empty: string
  bringToFront: string
  sendToBack: string
  removeLabel: string
  resetLabel: string
  wired?: boolean | undefined
  changed?: boolean | undefined
  onSelect: (index: number | undefined) => void
  onAdd: (box: CanvasCropBox) => void
  onChange: (index: number, box: CanvasCropBox) => void
  onRemove: (index: number) => void
  onOrder: (index: number, front: boolean) => void
  onReset?: (() => void) | undefined
}) {
  let root!: HTMLDivElement
  let svg!: SVGSVGElement
  const [layout, setLayout] = createSignal({ width: 1000, height: 1000 })
  const [draft, setDraft] = createSignal<CanvasCropBox>()
  const [drawn, setDrawn] = createSignal<CanvasCropBox>()
  const [menuBox, setMenuBox] = createSignal<number>()
  let drag: { id: number; x: number; y: number; clientX: number; clientY: number; moved: boolean } | undefined
  const point = (event: MouseEvent) => {
    const rect = svg.getBoundingClientRect()
    return { x: Math.max(0, Math.min(props.frame.width, (event.clientX - rect.left) / rect.width * props.frame.width)),
      y: Math.max(0, Math.min(props.frame.height, (event.clientY - rect.top) / rect.height * props.frame.height)) }
  }
  const hit = (at: { x: number; y: number }) => {
    for (let index = props.boxes.length - 1; index >= 0; index--) {
      const box = props.boxes[index]!
      if (at.x >= box.x && at.x <= box.x + box.width && at.y >= box.y && at.y <= box.y + box.height) return index
    }
    return undefined
  }
  const press = (event: PointerEvent) => {
    if (props.disabled || event.button !== 0) return
    const at = point(event)
    const edge = (event.target as Element).getAttribute('data-edge')
    // Handles keep their reach outside the box; the inside follows front-to-back picking.
    if (edge && (edge !== 'move' || hit(at) === props.selected)) { svg.focus({ preventScroll: true }); return }
    event.preventDefault()
    event.stopPropagation()
    svg.focus({ preventScroll: true })
    drag = { id: event.pointerId, ...at, clientX: event.clientX, clientY: event.clientY, moved: false }
    svg.setPointerCapture(event.pointerId)
  }
  const move = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId || props.disabled) return
    if (!drag.moved && Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) < 3) return
    drag.moved = true
    const at = point(event)
    let dx = at.x - drag.x, dy = at.y - drag.y
    if (event.shiftKey) {
      const side = Math.min(Math.max(Math.abs(dx), Math.abs(dy)), dx < 0 ? drag.x : props.frame.width - drag.x,
        dy < 0 ? drag.y : props.frame.height - drag.y)
      dx = (dx < 0 ? -1 : 1) * side; dy = (dy < 0 ? -1 : 1) * side
    }
    setDrawn({ x: Math.round(Math.min(drag.x, drag.x + dx)), y: Math.round(Math.min(drag.y, drag.y + dy)),
      width: Math.round(Math.abs(dx)), height: Math.round(Math.abs(dy)) })
  }
  const end = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId) return
    const current = drag, box = drawn()
    drag = undefined
    setDrawn(undefined)
    if (event.type !== 'pointerup' || props.disabled) return
    if (current.moved) {
      if (box && box.width >= 1 && box.height >= 1) props.onAdd(box)
    } else props.onSelect(hit(point(event)))
  }
  onMount(() => {
    root.addEventListener('pointerdown', press, true)
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0)
        setLayout({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(svg)
    onCleanup(() => { root.removeEventListener('pointerdown', press, true); observer.disconnect() })
  })
  const sx = () => layout().width / props.frame.width, sy = () => layout().height / props.frame.height
  const selected = () => props.selected === undefined ? undefined : props.boxes[props.selected]
  const normalized = () => {
    const box = selected()
    return box && { x: box.x / props.frame.width, y: box.y / props.frame.height,
      width: box.width / props.frame.width, height: box.height / props.frame.height }
  }
  const menu = (): ProductMenuItem[] => {
    const index = menuBox()
    return index === undefined ? props.wired ? [{ label: props.resetLabel, disabled: props.disabled || !props.changed, onSelect: () => props.onReset?.() }] : []
      : [{ label: props.bringToFront, disabled: props.disabled || index === props.boxes.length - 1, onSelect: () => props.onOrder(index, true) },
        { label: props.sendToBack, disabled: props.disabled || index === 0, onSelect: () => props.onOrder(index, false) },
        { label: props.removeLabel, intent: 'remove', disabled: props.disabled === true, onSelect: () => props.onRemove(index) }]
  }
  return <ProductContextMenu label={props.label} items={menu()}>
    <div ref={root} class="dinkster-regions" onContextMenu={(event) => {
      const index = hit(point(event))
      setMenuBox(index)
      if (index !== undefined) props.onSelect(index)
      if (index === undefined && !props.wired) { event.preventDefault(); event.stopPropagation() }
    }} on:keydown={(event) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
      if (event.key === 'Escape') { event.stopPropagation(); props.onSelect(undefined) }
      if (event.key === 'Delete' && props.selected !== undefined && !props.disabled) {
        event.preventDefault(); event.stopPropagation(); props.onRemove(props.selected)
      }
    }}>
      <svg ref={svg} class="dinkster-regions-boxes" viewBox={`0 0 ${layout().width} ${layout().height}`}
        role="application" aria-label={props.label} tabindex={props.disabled ? undefined : 0}
        onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
        <For each={props.boxes}>{(box, index) => {
          const shown = () => index() === props.selected && draft() ? {
            x: draft()!.x * props.frame.width, y: draft()!.y * props.frame.height,
            width: draft()!.width * props.frame.width, height: draft()!.height * props.frame.height,
          } : box
          return <g class="dinkster-region" color={props.color} data-selected={index() === props.selected ? 'true' : undefined}>
            <rect x={shown().x * sx()} y={shown().y * sy()} width={shown().width * sx()} height={shown().height * sy()}
              stroke={props.color} fill={props.color} />
            <foreignObject x={shown().x * sx() + 4} y={shown().y * sy() + 4}
              width={Math.max(0, shown().width * sx() - 8)} height={Math.max(0, shown().height * sy() - 8)}>
              <div class="dinkster-region-tag"><span>{index() + 1}{box.label ? ` ${box.label}` : ''}</span></div>
            </foreignObject>
          </g>
        }}</For>
        <Show when={drawn()}>{(box) => <rect class="dinkster-region-draft" x={box().x * sx()} y={box().y * sy()}
          width={box().width * sx()} height={box().height * sy()} />}</Show>
        <Show when={!props.boxes.length && !drawn()}><text class="dinkster-regions-empty" x={layout().width / 2} y={layout().height / 2}>{props.empty}</text></Show>
      </svg>
      <Show when={normalized()}>{(box) => <CanvasCropOverlay box={draft() ?? box()} label={props.label} shade={false} square={props.frame}
        disabled={props.disabled === true} onMove={setDraft} onEnd={(cancelled) => {
          const moved = draft(), index = props.selected
          setDraft(undefined)
          if (!moved || cancelled || index === undefined || props.disabled) return
          const width = Math.max(1, Math.min(props.frame.width, Math.round(moved.width * props.frame.width)))
          const height = Math.max(1, Math.min(props.frame.height, Math.round(moved.height * props.frame.height)))
          props.onChange(index, { x: Math.max(0, Math.min(props.frame.width - width, Math.round(moved.x * props.frame.width))),
            y: Math.max(0, Math.min(props.frame.height - height, Math.round(moved.y * props.frame.height))), width, height })
        }} />}</Show>
    </div>
  </ProductContextMenu>
}
