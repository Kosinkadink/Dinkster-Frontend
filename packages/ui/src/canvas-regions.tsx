import { For, Index, Show, createEffect, createMemo, createSignal, createUniqueId, onCleanup, onMount } from 'solid-js'
import Plus from 'lucide-solid/icons/plus'
import X from 'lucide-solid/icons/x'
import { CanvasClosedRow, CanvasRowField } from './canvas-field.js'
import { CanvasEditorLine, CanvasEditorNumber, CanvasEditorSection } from './canvas-editor.js'
import { ProductColorInput } from './color-input.js'
import { ProductIconButton } from './controls.js'
import { CanvasCropOverlay, fitCanvasEditorBox, type CanvasCropBox } from './canvas-media.js'
import { ProductContextMenu, type ProductMenuItem } from './menu.js'

/** One region's pixel box. The caller retains its mask, score and other properties. */
export interface CanvasRegionBox extends CanvasCropBox { readonly label?: string | undefined }

/** The picked area's fields; metadata not named here belongs to the caller. */
export interface CanvasRegionFields extends CanvasRegionBox {
  readonly text: string
  readonly colors: readonly string[]
}

function RegionText(props: { label: string; value: string; focus?: boolean; onChange: (value: string) => void }) {
  const [editing, setEditing] = createSignal(props.focus === true)
  const [draft, setDraft] = createSignal(props.value)
  let slot!: HTMLDivElement
  const finish = () => {
    if (!editing()) return
    setEditing(false)
    if (draft() !== props.value) props.onChange(draft())
  }
  const begin = () => { setDraft(props.value); setEditing(true) }
  const focusPicture = () => slot.closest('.dinkster-canvas-editor')?.querySelector<SVGSVGElement>('.dinkster-regions-boxes')?.focus({ preventScroll: true })
  return <div ref={slot} class="dinkster-canvas-editor-field-slot" onFocusOut={(event) => {
    if (!slot.contains(event.relatedTarget as Node | null)) finish()
  }}>
    <CanvasClosedRow label={props.label} value={props.value} onOpen={begin} />
    <Show when={editing()}><CanvasRowField look="flat-title" rowWidth={slot.offsetWidth + 2} place="right"
      label={props.label} value={draft()} inputLabel={props.label} onInput={setDraft}
      inputRef={(input) => queueMicrotask(() => { input.focus(); input.select() })}
      onKeyDown={(event) => {
        if (event.isComposing) return
        if (event.key === 'Enter') { event.preventDefault(); finish(); focusPicture() }
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setEditing(false); focusPicture() }
      }} /></Show>
  </div>
}

/** Shared picked-box controls. Fold state is owned by the node's persisted view. */
export function CanvasRegionControls(props: {
  box: CanvasRegionFields
  frame: { readonly width: number; readonly height: number }
  defaultColor: string
  focusLabel?: boolean
  readOnly?: boolean
  textOpen: boolean
  positionOpen: boolean
  labels: { readonly label: string; readonly textAndColors: string; readonly text: string; readonly colors: string;
    readonly addColor: string; readonly colorAt: (index: number) => string; readonly removeColorAt: (index: number) => string; readonly position: string;
    readonly x: string; readonly y: string; readonly width: string; readonly height: string }
  onFold: (section: 'text' | 'position', open: boolean) => void
  onChange: (change: Partial<CanvasRegionFields>) => void
}) {
  const [colors, setColors] = createSignal(props.box.colors)
  createEffect(() => setColors(props.box.colors))
  const storeColors = () => props.onChange({ colors: colors() })
  const place = (part: keyof CanvasCropBox, value: number) => {
    const box = { ...props.box, [part]: value }
    // A numeric edit stops at the same edge as a pointer gesture.
    box.width = Math.min(props.frame.width - box.x, box.width)
    box.height = Math.min(props.frame.height - box.y, box.height)
    props.onChange({ x: box.x, y: box.y, width: box.width, height: box.height })
  }
  return <>
    <CanvasEditorLine readOnly={props.readOnly}><RegionText label={props.labels.label} value={props.box.label ?? ''}
      focus={props.focusLabel === true} onChange={(label) => props.onChange({ label })} /></CanvasEditorLine>
    <CanvasEditorSection label={props.labels.textAndColors} open={props.textOpen} onToggle={(open) => props.onFold('text', open)}>
      <CanvasEditorLine readOnly={props.readOnly}><RegionText label={props.labels.text} value={props.box.text} onChange={(text) => props.onChange({ text })} /></CanvasEditorLine>
      <CanvasEditorLine readOnly={props.readOnly}><span class="dinkster-region-colors-label">{props.labels.colors}</span>
        <Show when={colors().length < 5}><ProductIconButton icon={Plus} label={props.labels.addColor} intent="add"
          onClick={() => { setColors([...colors(), props.box.colors.at(-1) ?? props.defaultColor]); storeColors() }} /></Show>
      </CanvasEditorLine>
      <Index each={colors()}>{(color, index) => <div class="dinkster-region-color"><CanvasEditorLine readOnly={props.readOnly}>
        <ProductColorInput value={color()} aria-label={props.labels.colorAt(index + 1)}
          onChange={(next) => setColors(colors().map((item, at) => at === index ? next : item))} onCommit={storeColors} />
        <ProductIconButton icon={X} label={props.labels.removeColorAt(index + 1)} intent="remove"
          onClick={() => { setColors(colors().filter((_, at) => at !== index)); storeColors() }} />
      </CanvasEditorLine></div>}</Index>
    </CanvasEditorSection>
    <CanvasEditorSection label={props.labels.position} open={props.positionOpen} onToggle={(open) => props.onFold('position', open)}>
      <For each={['x', 'y', 'width', 'height'] as const}>{(part) => <CanvasEditorLine readOnly={props.readOnly}>
        <CanvasEditorNumber label={props.labels[part]} value={props.box[part]} min={part === 'x' || part === 'y' ? 0 : 1}
          max={part === 'x' ? props.frame.width - props.box.width : part === 'y' ? props.frame.height - props.box.height
            : part === 'width' ? props.frame.width - props.box.x : props.frame.height - props.box.y}
          onChange={(value) => place(part, value)} />
      </CanvasEditorLine>}</For>
    </CanvasEditorSection>
  </>
}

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
  const boxes = createMemo(() => props.boxes.map((box) => ({ ...box, ...fitCanvasEditorBox(box, props.frame) })))
  let drag: { id: number; x: number; y: number; clientX: number; clientY: number; moved: boolean } | undefined
  const point = (event: MouseEvent) => {
    const rect = svg.getBoundingClientRect()
    return { x: Math.max(0, Math.min(props.frame.width, (event.clientX - rect.left) / rect.width * props.frame.width)),
      y: Math.max(0, Math.min(props.frame.height, (event.clientY - rect.top) / rect.height * props.frame.height)) }
  }
  const hit = (at: { x: number; y: number }) => {
    for (let index = boxes().length - 1; index >= 0; index--) {
      const box = boxes()[index]!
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
  const selected = () => props.selected === undefined ? undefined : boxes()[props.selected]
  const normalized = () => {
    const box = selected()
    return box && { x: box.x / props.frame.width, y: box.y / props.frame.height,
      width: box.width / props.frame.width, height: box.height / props.frame.height }
  }
  const menu = (): ProductMenuItem[] => {
    const index = menuBox()
    return index === undefined ? props.wired ? [{ label: props.resetLabel, disabled: props.disabled || !props.changed, showWhenDisabled: true, onSelect: () => props.onReset?.() }] : []
      : [{ label: props.bringToFront, disabled: props.disabled || index === props.boxes.length - 1, showWhenDisabled: true, onSelect: () => props.onOrder(index, true) },
        { label: props.sendToBack, disabled: props.disabled || index === 0, showWhenDisabled: true, onSelect: () => props.onOrder(index, false) },
        { label: props.removeLabel, intent: 'remove', disabled: props.disabled === true, showWhenDisabled: true, onSelect: () => props.onRemove(index) }]
  }
  return <ProductContextMenu label={props.label} items={menu()}>
    <div ref={root} class="dinkster-regions" data-own-menu="" onContextMenu={(event) => {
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
        <For each={boxes()}>{(box, index) => {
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
      <Show when={normalized()}>{(box) => <CanvasCropOverlay box={draft() ?? box()} label={props.label} shade={false} square={props.frame} bounded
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

/**
 * Regions drawn for looking only: numbered boxes with their labels, a filled
 * outline for a region with a mask, on `background` when given and inside a
 * dashed frame of `frame`'s size when not.
 */
export function CanvasRegionsPicture(props: {
  frame: { readonly width: number; readonly height: number }
  regions: readonly { readonly box: CanvasCropBox; readonly label?: string | undefined; readonly mask?: string | undefined }[]
  /** Numbered dots; an undefined point is hidden and keeps its number. */
  points?: readonly ({ readonly x: number; readonly y: number } | undefined)[] | undefined
  color: string
  background?: string | undefined
  label: string
}) {
  let svg!: SVGSVGElement
  const [layout, setLayout] = createSignal({ width: 0, height: 0 })
  const id = createUniqueId()
  onMount(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setLayout({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(svg)
    onCleanup(() => observer.disconnect())
  })
  const fit = () => {
    const scale = Math.min(layout().width / props.frame.width, layout().height / props.frame.height)
    const width = props.frame.width * scale, height = props.frame.height * scale
    return { scale, x: (layout().width - width) / 2, y: (layout().height - height) / 2, width, height }
  }
  return <svg ref={svg} class="dinkster-regions-picture" role="img" aria-label={props.label}
    viewBox={`0 0 ${layout().width} ${layout().height}`}>
    <Show when={fit().scale > 0}>
      <Show when={props.background} fallback={<rect class="dinkster-regions-picture-frame"
        x={fit().x + 0.5} y={fit().y + 0.5} width={Math.max(0, fit().width - 1)} height={Math.max(0, fit().height - 1)} />}>
        {(href) => <image href={href()} x={fit().x} y={fit().y} width={fit().width} height={fit().height} preserveAspectRatio="none" />}
      </Show>
      <For each={props.regions}>{(region, index) => {
        const box = () => ({ x: fit().x + region.box.x * fit().scale, y: fit().y + region.box.y * fit().scale,
          width: region.box.width * fit().scale, height: region.box.height * fit().scale })
        return <g class="dinkster-region" color={props.color}>
          <Show when={region.mask}>{(mask) => <>
            <mask id={`${id}-${index()}`} maskUnits="userSpaceOnUse" x={fit().x} y={fit().y} width={fit().width} height={fit().height}>
              <image href={mask()} x={fit().x} y={fit().y} width={fit().width} height={fit().height} preserveAspectRatio="none" />
            </mask>
            <rect class="dinkster-region-mask" x={fit().x} y={fit().y} width={fit().width} height={fit().height}
              fill={props.color} mask={`url(#${id}-${index()})`} />
          </>}</Show>
          <rect x={box().x} y={box().y} width={box().width} height={box().height} stroke={props.color} fill={props.color} />
          <foreignObject x={box().x + 4} y={box().y + 4} width={Math.max(0, box().width - 8)} height={Math.max(0, box().height - 8)}>
            <div class="dinkster-region-tag"><span>{index() + 1}{region.label ? ` ${region.label}` : ''}</span></div>
          </foreignObject>
        </g>
      }}</For>
      <For each={props.points ?? []}>{(point, index) => <Show when={point}>{(at) =>
        <g class="dinkster-point" color={props.color}>
          <circle cx={fit().x + at().x * fit().scale} cy={fit().y + at().y * fit().scale} r={4.5} fill={props.color} />
          <text x={fit().x + at().x * fit().scale + 8} y={fit().y + at().y * fit().scale + 4}>{index() + 1}</text>
        </g>
      }</Show>}</For>
    </Show>
  </svg>
}
