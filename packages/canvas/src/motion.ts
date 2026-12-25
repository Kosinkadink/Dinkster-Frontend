import type { NodeProgress } from '@dinkster/core'
import type { LayoutBox, LayoutLine, LayoutRow, NodeLayout, PinLayout } from './layout.js'
import { canvasPaintTokens } from './tokens.js'

const productMotion = canvasPaintTokens.motion
const productMotionProgress = productMotion.sample

/** Only interpolate advances within a running attempt, never a reset or a restored snapshot. */
export class HeaderProgress {
  private advances = new Map<string, { from: number; started: number }>()

  clear(): void { this.advances.clear() }

  update(before: Readonly<Record<string, NodeProgress>>, after: Readonly<Record<string, NodeProgress>>): void {
    const now = performance.now()
    for (const id of this.advances.keys()) {
      if (after[id]?.state !== 'running' || !Number.isFinite(after[id]?.value)) this.advances.delete(id)
    }
    for (const [id, next] of Object.entries(after)) {
      const previous = before[id]
      if (next.state !== 'running' || previous?.state !== 'running' || !Number.isFinite(next.value)) continue
      const from = previous.value ?? 0
      if (next.value! > from) this.advances.set(id, { from: this.sample(id, from, now), started: now })
      else if (next.value !== from) this.advances.delete(id)
    }
  }

  sample(id: string, value: number, now: number): number {
    const target = Math.min(1, Math.max(0, value))
    const advance = this.advances.get(id)
    if (!advance) return target
    const elapsed = now - advance.started
    if (elapsed >= productMotion.fast) {
      this.advances.delete(id)
      return target
    }
    return advance.from + (target - advance.from) * productMotionProgress(elapsed / productMotion.fast)
  }
}

export function rowMotionKey(row: LayoutRow): string {
  switch (row.kind) {
    case 'section': return `section:${row.sectionId}`
    case 'member': return `member:${row.memberId}`
    case 'ports': return `ports:${row.input?.portId ?? ''}:${row.output?.portId ?? ''}`
    case 'widget': case 'editorSpace': case 'fallback': case 'fieldStatus': return `${row.kind}:${row.valueKey}`
    case 'button': return `button:${row.buttonId}`
    case 'note': return `note:${row.noteId}`
    case 'growth': return `growth:${row.construct}`
  }
}

/** Values and ordinary node reflow are immediate; disclosure changes morph. */
export function foldChanged(from: NodeLayout, to: NodeLayout): boolean {
  const state = (layout: NodeLayout) => JSON.stringify([
    layout.minimized === true,
    layout.preview?.folded === true,
    layout.textOutput?.folded === true,
    layout.rows.filter((row) => row.kind === 'section').map((row) => [row.sectionId, row.collapsed]),
    layout.rows.filter((row) => row.kind === 'editorSpace').map(rowMotionKey),
    layout.lines?.map((line) => [line.key, line.folded]),
  ])
  return state(from) !== state(to)
}

export interface FoldPaint {
  readonly layout: NodeLayout
  readonly rowOpacity: ReadonlyMap<LayoutRow, number>
  readonly pinOpacity: ReadonlyMap<PinLayout, number>
  readonly boxOpacity: ReadonlyMap<LayoutBox, number>
  readonly lineOpacity: ReadonlyMap<LayoutLine, number>
  readonly regionOpacity: ReadonlyMap<string, number>
  readonly rowClip: ReadonlyMap<LayoutRow, { y: number; height: number }>
  readonly arrows: ReadonlyMap<string, number>
}

/** Presence follows layout progress in both directions; surviving parts stay opaque. */
export function foldOpacity(from: number, visible: boolean, elapsed: number): number {
  const progress = productMotionProgress(elapsed / productMotion.fold)
  return from + (Number(visible) - from) * progress
}

/** Keep stable row identities while the enclosing boxes and pin anchors reflow. */
export function foldForPaint(from: NodeLayout, to: NodeLayout, elapsed: number, initial?: FoldPaint,
  pinVisible: (pin: PinLayout, layout: NodeLayout) => boolean = (pin, layout) =>
    !pin.stacked && !pin.lineHidden && !layout.minimized): FoldPaint {
  const progress = productMotionProgress(elapsed / productMotion.fold)
  const mix = (a: number, b: number) => a + (b - a) * progress
  const opacity = (before: boolean, after: boolean, sampled?: number) => foldOpacity(sampled ?? Number(before), after, elapsed)
  const fromRegion = from.preview ?? from.textOutput
  const toRegion = to.preview ?? to.textOutput
  const fromRows = new Map(from.rows.map((row) => [rowMotionKey(row), row]))
  const toRows = new Map(to.rows.map((row) => [rowMotionKey(row), row]))
  const boxOpacity = new Map<LayoutBox, number>()
  const boxes = [...to.boxes ?? [], ...from.boxes?.filter((box) => !to.boxes?.some((next) => next.id === box.id)) ?? []].map((box) => {
    const old = from.boxes?.find((candidate) => candidate.id === box.id)
    const next = to.boxes?.find((candidate) => candidate.id === box.id)
    const projected = { ...box, y: mix(old?.y ?? box.y, next?.y ?? to.headerHeight),
      height: mix(old?.height ?? 0, next?.height ?? 0), width: mix(old?.width ?? box.width, next?.width ?? box.width) }
    boxOpacity.set(projected, opacity(old !== undefined, next !== undefined, old && initial?.boxOpacity.get(old)))
    return projected
  })
  const rowOpacity = new Map<LayoutRow, number>()
  const rowClip = new Map<LayoutRow, { y: number; height: number }>()
  const rows = [...to.rows, ...from.rows.filter((row) => !toRows.has(rowMotionKey(row)))].map((row) => {
    const before = fromRows.get(rowMotionKey(row))
    const after = toRows.get(rowMotionKey(row))
    const y = mix(before?.y ?? row.y, after?.y ?? row.y)
    const projected = { ...row, y, height: mix(before?.height ?? row.height, after?.height ?? row.height),
      ...('top' in row ? { top: y + row.top - row.y } : {}) }
    rowOpacity.set(projected, opacity(before !== undefined, after !== undefined, before && initial?.rowOpacity.get(before)))
    const source = after === undefined ? from : to
    const enclosing = source.boxes?.filter((box) => row.y >= box.y && row.y < box.y + box.height &&
      !(row.kind === 'section' && row.sectionId === box.id)).sort((a, b) => b.depth - a.depth)[0]
    const box = boxes.find((box) => box.id === enclosing?.id)
    if (box !== undefined) {
      const header = source.rows.find((row) => row.kind === 'section' && row.sectionId === box.id)
      const inset = header?.height ?? 0
      rowClip.set(projected, { y: box.y + inset, height: Math.max(0, box.height - inset) })
    }
    return projected
  })
  for (const row of rows) {
    const key = rowMotionKey(row)
    if (fromRows.has(key) && toRows.has(key)) continue
    const source = toRows.has(key) ? to : from
    const original = toRows.get(key) ?? fromRows.get(key)!
    const following = source.rows.find((candidate) => candidate.y >= original.y + original.height &&
      fromRows.has(rowMotionKey(candidate)) && toRows.has(rowMotionKey(candidate)))
    const rowEdge = following === undefined ? undefined : rows.find((candidate) => rowMotionKey(candidate) === rowMotionKey(following))?.y
    const regionEdges = fromRegion !== undefined && toRegion !== undefined && original.y + original.height <= (source.preview ?? source.textOutput)!.y
      ? [mix(fromRegion.y, toRegion.y)] : []
    const edge = rowEdge === undefined && regionEdges.length === 0 ? undefined : Math.min(rowEdge ?? Infinity, ...regionEdges)
    if (edge === undefined) continue
    const clip = rowClip.get(row)
    const top = clip?.y ?? row.y
    const bottom = Math.min(edge, clip === undefined ? row.y + row.height : clip.y + clip.height)
    rowClip.set(row, { y: top, height: Math.max(0, bottom - top) })
  }
  const arrows = new Map<string, number>([['node', mix(initial?.arrows.get('node') ?? (from.minimized ? 0 : 1), to.minimized ? 0 : 1)]])
  for (const row of rows) {
    if (row.kind !== 'section') continue
    const before = fromRows.get(rowMotionKey(row))
    const after = toRows.get(rowMotionKey(row))
    arrows.set(row.sectionId, mix(initial?.arrows.get(row.sectionId) ?? (before?.kind === 'section' && before.collapsed ? 0 : 1),
      after?.kind === 'section' && after.collapsed ? 0 : 1))
  }
  const pinKey = (pin: PinLayout) => `${pin.direction}:${pin.portId}:${pin.widgetTap === true}`
  const oldPins = new Map(from.pins.map((pin) => [pinKey(pin), pin]))
  const newPins = new Map(to.pins.map((pin) => [pinKey(pin), pin]))
  const pinOpacity = new Map<PinLayout, number>()
  const pins = [...to.pins, ...from.pins.filter((pin) => !newPins.has(pinKey(pin)))].map((pin) => {
    const before = oldPins.get(pinKey(pin))
    const after = newPins.get(pinKey(pin))
    const projected = { ...pin, y: mix(before?.y ?? pin.y, after?.y ?? pin.y),
      ...(pin.x === undefined ? {} : { x: mix(before?.x ?? pin.x, after?.x ?? pin.x) }),
      ...(pin.innerX === undefined ? {} : { innerX: mix(before?.innerX ?? pin.innerX, after?.innerX ?? pin.innerX) }),
    }
    pinOpacity.set(projected, opacity(before !== undefined && pinVisible(before, from),
      after !== undefined && pinVisible(after, to), before && initial?.pinOpacity.get(before)))
    return projected
  })
  const regionOpacity = new Map<string, number>()
  const region = <T extends { x: number; y: number; height: number; width: number; folded?: true; compact?: true }>(before: T | undefined, after: T | undefined): T | undefined => {
    const value = after ?? before
    const bodyVisible = (value: T | undefined) => value !== undefined && !value.folded && !value.compact
    regionOpacity.set('surface', opacity(before !== undefined, after !== undefined, initial?.regionOpacity.get('surface')))
    regionOpacity.set('body', opacity(bodyVisible(before), bodyVisible(after), initial?.regionOpacity.get('body')))
    return value === undefined ? undefined : { ...value,
      x: mix(before?.x ?? value.x, after?.x ?? value.x),
      y: mix(before?.y ?? value.y, after?.y ?? value.y),
      height: mix(before?.height ?? 0, after?.height ?? 0),
      width: mix(before?.width ?? value.width, after?.width ?? value.width) }
  }
  // Preview and text output are two renderings of the same retained result surface.
  const surface = region(fromRegion, toRegion)
  const preview = to.preview !== undefined || toRegion === undefined && from.preview !== undefined ? surface : undefined
  const textOutput = preview === undefined ? surface : undefined
  const lineOpacity = new Map<LayoutLine, number>()
  const lines = [...to.lines ?? [], ...from.lines?.filter((line) => !to.lines?.some((next) => next.key === line.key)) ?? []].map((line) => {
    const before = from.lines?.find((candidate) => candidate.key === line.key)
    const after = to.lines?.find((candidate) => candidate.key === line.key)
    const source = after === undefined || after.folded && before !== undefined ? from : to
    const geometry = source === from ? before! : after!
    const { railInset: _railInset, ...rest } = line
    const projected = { ...rest, ...(geometry.railInset === undefined ? {} : { railInset: geometry.railInset }),
      first: rows.findIndex((row) => rowMotionKey(row) === rowMotionKey(source.rows[geometry.first]!)),
      last: rows.findIndex((row) => rowMotionKey(row) === rowMotionKey(source.rows[geometry.last]!)) }
    lineOpacity.set(projected, opacity(before !== undefined && !before.folded, after !== undefined && !after.folded,
      before && initial?.lineOpacity.get(before)))
    return projected
  })
  const { minimized: _minimized, preview: _preview, textOutput: _textOutput, ...layout } = to
  return { layout: { ...layout,
    width: mix(from.width, to.width), height: mix(from.height, to.height), rows, boxes, lines,
    pins,
    ...(preview === undefined ? {} : { preview }),
    ...(textOutput === undefined ? {} : { textOutput }),
  }, rowOpacity, pinOpacity, boxOpacity, lineOpacity, regionOpacity, rowClip, arrows }
}
