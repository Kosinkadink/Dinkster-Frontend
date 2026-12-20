import type { NodeProgress } from '@dinkster/core'
import type { LayoutRow, NodeLayout } from './layout.js'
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

/** Values and ordinary reflow are immediate; only disclosure changes morph. */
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
  readonly rowClip: ReadonlyMap<LayoutRow, { y: number; height: number }>
  readonly arrows: ReadonlyMap<string, number>
}

/** Keep stable row identities while the enclosing boxes and pin anchors reflow. */
export function foldForPaint(from: NodeLayout, to: NodeLayout, elapsed: number, initial?: FoldPaint): FoldPaint {
  const progress = productMotionProgress(elapsed / productMotion.fold)
  const fade = productMotionProgress((elapsed - productMotion.foldRowsDelay) / productMotion.foldRows)
  const mix = (a: number, b: number) => a + (b - a) * progress
  const fromRows = new Map(from.rows.map((row) => [rowMotionKey(row), row]))
  const toRows = new Map(to.rows.map((row) => [rowMotionKey(row), row]))
  const boxes = [...to.boxes ?? [], ...from.boxes?.filter((box) => !to.boxes?.some((next) => next.id === box.id)) ?? []].map((box) => {
    const old = from.boxes?.find((candidate) => candidate.id === box.id)
    const next = to.boxes?.find((candidate) => candidate.id === box.id)
    return { ...box, y: mix(old?.y ?? box.y, next?.y ?? to.headerHeight),
      height: mix(old?.height ?? 0, next?.height ?? 0), width: mix(old?.width ?? box.width, next?.width ?? box.width) }
  })
  const rowOpacity = new Map<LayoutRow, number>()
  const rowClip = new Map<LayoutRow, { y: number; height: number }>()
  const rows = [...to.rows, ...from.rows.filter((row) => !toRows.has(rowMotionKey(row)))].map((row) => {
    const before = fromRows.get(rowMotionKey(row))
    const after = toRows.get(rowMotionKey(row))
    const y = mix(before?.y ?? row.y, after?.y ?? row.y)
    const projected = { ...row, y, height: mix(before?.height ?? row.height, after?.height ?? row.height),
      ...('top' in row ? { top: y + row.top - row.y } : {}) }
    const opacity = before === undefined ? canvasPaintTokens.opacity.hidden : initial?.rowOpacity.get(before) ?? 1
    rowOpacity.set(projected, opacity + ((after === undefined ? 0 : 1) - opacity) * (after === undefined ? fade : progress))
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
    if (following === undefined) continue
    const edge = rows.find((candidate) => rowMotionKey(candidate) === rowMotionKey(following))?.y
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
  const oldPins = new Map(from.pins.map((pin) => [`${pin.direction}:${pin.portId}:${pin.widgetTap === true}`, pin]))
  const region = <T extends { y: number; height: number; width: number }>(before: T | undefined, after: T | undefined): T | undefined => {
    const value = after ?? before
    return value === undefined ? undefined : { ...value,
      y: mix(before?.y ?? from.headerHeight, after?.y ?? to.headerHeight),
      height: mix(before?.height ?? 0, after?.height ?? 0),
      width: mix(before?.width ?? value.width, after?.width ?? value.width) }
  }
  const preview = region(from.preview, to.preview)
  const textOutput = region(from.textOutput, to.textOutput)
  const { minimized: _minimized, preview: _preview, textOutput: _textOutput, ...layout } = to
  return { layout: { ...layout,
    width: mix(from.width, to.width), height: mix(from.height, to.height), rows, boxes,
    pins: to.pins.map((pin) => ({ ...pin, y: mix(oldPins.get(`${pin.direction}:${pin.portId}:${pin.widgetTap === true}`)?.y ?? pin.y, pin.y) })),
    ...(preview === undefined ? {} : { preview }),
    ...(textOutput === undefined ? {} : { textOutput }),
  }, rowOpacity, rowClip, arrows }
}
