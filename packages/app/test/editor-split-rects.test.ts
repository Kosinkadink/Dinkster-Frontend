/**
 * Editor split geometry (#165): pure pixel rects for group panes and
 * dividers inside the center region, plus tab-drag drop-zone resolution.
 */
import { describe, expect, it } from 'vitest'
import {
  SPLIT_RATIO_MAX,
  SPLIT_RATIO_MIN,
  type EditorGroup,
  type EditorLayoutNode,
  type EditorSplit,
} from '../src/editor-layout.js'
import { computeSplitRects, splitDropPreviewRect, splitDropTargetAt, splitRatioAtPointer, SPLIT_DIVIDER_THICKNESS, type SplitRect } from '../src/editor-split-rects.js'

const group = (id: string, tabIds: readonly string[] = ['t']): EditorGroup => ({
  kind: 'group',
  id,
  tabIds,
  activeTabId: tabIds[0] ?? '',
})

const split = (
  first: EditorLayoutNode,
  second: EditorLayoutNode,
  direction: 'row' | 'column' = 'row',
  ratio = 0.5,
): EditorSplit => ({ kind: 'split', direction, ratio, first, second })

const region: SplitRect = { x: 0, y: 0, width: 806, height: 600 }

describe('computeSplitRects', () => {
  it('a single group fills the container and yields no dividers', () => {
    const rects = computeSplitRects(group('g1'), region)
    expect(rects.groups).toEqual([{ id: 'g1', rect: region }])
    expect(rects.dividers).toEqual([])
  })

  it('a row split places panes left/right of a full-height divider', () => {
    const rects = computeSplitRects(split(group('g1'), group('g2')), region)
    // usable = 806 - 6 = 800, first = 400
    expect(rects.groups).toEqual([
      { id: 'g1', rect: { x: 0, y: 0, width: 400, height: 600 } },
      { id: 'g2', rect: { x: 406, y: 0, width: 400, height: 600 } },
    ])
    expect(rects.dividers).toEqual([
      {
        path: [],
        direction: 'row',
        ratio: 0.5,
        rect: { x: 400, y: 0, width: SPLIT_DIVIDER_THICKNESS, height: 600 },
        area: region,
      },
    ])
  })

  it('a column split stacks panes above/below a full-width divider', () => {
    const rects = computeSplitRects(split(group('g1'), group('g2'), 'column', 0.25), {
      x: 10,
      y: 20,
      width: 400,
      height: 306,
    })
    // usable = 300, first = 75
    expect(rects.groups).toEqual([
      { id: 'g1', rect: { x: 10, y: 20, width: 400, height: 75 } },
      { id: 'g2', rect: { x: 10, y: 101, width: 400, height: 225 } },
    ])
    expect(rects.dividers[0]).toMatchObject({
      direction: 'column',
      rect: { x: 10, y: 95, width: 400, height: SPLIT_DIVIDER_THICKNESS },
    })
  })

  it('nested splits carry setSplitRatioAt paths and their own areas', () => {
    const tree = split(split(group('g1'), group('g2'), 'column'), group('g3'))
    const rects = computeSplitRects(tree, region)
    expect(rects.groups.map((pane) => pane.id)).toEqual(['g1', 'g2', 'g3'])
    expect(rects.dividers.map((divider) => divider.path)).toEqual([['first'], []])
    const inner = rects.dividers[0]!
    expect(inner.area).toEqual({ x: 0, y: 0, width: 400, height: 600 })
    expect(rects.dividers[1]!.area).toEqual(region)
  })

})

describe('splitRatioAtPointer', () => {
  const divider = computeSplitRects(split(group('g1'), group('g2')), region).dividers[0]!

  it('maps the pointer position along the split axis to a clamped ratio', () => {
    expect(splitRatioAtPointer(divider, 403, 300)).toBe(0.5)
    expect(splitRatioAtPointer(divider, 203, 300)).toBe(0.25)
    expect(splitRatioAtPointer(divider, -500, 300)).toBe(SPLIT_RATIO_MIN)
    expect(splitRatioAtPointer(divider, 5000, 300)).toBe(SPLIT_RATIO_MAX)
  })

  it('uses the vertical axis for column dividers', () => {
    const column = computeSplitRects(split(group('g1'), group('g2'), 'column'), region).dividers[0]!
    // usable = 600 - 6 = 594; (300 - 3) / 594 = 0.5
    expect(splitRatioAtPointer(column, 0, 300)).toBe(0.5)
    expect(splitRatioAtPointer(column, 0, -100)).toBe(SPLIT_RATIO_MIN)
  })

})

describe('splitDropTargetAt', () => {
  const rects = computeSplitRects(split(group('g1'), group('g2')), region)
  // g1 pane: 0..400 wide, 600 tall; both axes use outer thirds.

  it('resolves edge bands, center, and the containing pane', () => {
    expect(splitDropTargetAt(rects, 120, 300)).toEqual({ groupId: 'g1', zone: 'left' })
    expect(splitDropTargetAt(rects, 280, 300)).toEqual({ groupId: 'g1', zone: 'right' })
    expect(splitDropTargetAt(rects, 200, 140)).toEqual({ groupId: 'g1', zone: 'top' })
    expect(splitDropTargetAt(rects, 200, 460)).toEqual({ groupId: 'g1', zone: 'bottom' })
    expect(splitDropTargetAt(rects, 140, 300)).toEqual({ groupId: 'g1', zone: 'center' })
    expect(splitDropTargetAt(rects, 260, 300)).toEqual({ groupId: 'g1', zone: 'center' })
    expect(splitDropTargetAt(rects, 200, 200)).toEqual({ groupId: 'g1', zone: 'center' })
    expect(splitDropTargetAt(rects, 200, 399)).toEqual({ groupId: 'g1', zone: 'center' })
    expect(splitDropTargetAt(rects, 200, 400)).toEqual({ groupId: 'g1', zone: 'bottom' })
    expect(splitDropTargetAt(rects, 606, 300)).toEqual({ groupId: 'g2', zone: 'center' })
  })

  it('a wide canvas splits anywhere in its outer thirds, not only at the edge', () => {
    const wide = computeSplitRects(group('g1'), { x: 0, y: 0, width: 1500, height: 900 })
    expect(splitDropTargetAt(wide, 480, 450)).toEqual({ groupId: 'g1', zone: 'left' })
    expect(splitDropTargetAt(wide, 1020, 450)).toEqual({ groupId: 'g1', zone: 'right' })
    expect(splitDropTargetAt(wide, 750, 450)).toEqual({ groupId: 'g1', zone: 'center' })
  })

  it('uses proportional thirds and the nearest normalized edge in offset wide and tall panes', () => {
    for (const [width, height] of [
      [1500, 900],
      [600, 1500],
    ] as const) {
      const pane = { x: 137, y: 83, width, height }
      const offset = computeSplitRects(group('offset'), pane)
      for (const [nx, ny, zone] of [
        [0.3, 0.2, 'top'],
        [0.7, 0.8, 'bottom'],
        [0.2, 0.3, 'left'],
        [0.8, 0.7, 'right'],
        [0.5, 0.32, 'top'],
        [0.5, 0.68, 'bottom'],
        [0.5, 1 / 3, 'center'],
        [0.5, 2 / 3, 'bottom'],
        [1 / 3, 2 / 3, 'bottom'],
        [2 / 3, 1 / 3, 'right'],
        [0.32, 0.5, 'left'],
        [0.68, 0.5, 'right'],
        [0.2, 0.2, 'left'],
        [0.5, 0.5, 'center'],
      ] as const) {
        expect(splitDropTargetAt(offset, pane.x + pane.width * nx, pane.y + pane.height * ny)).toEqual({
          groupId: 'offset',
          zone,
        })
      }
      expect(splitDropTargetAt(offset, pane.x - 1, pane.y)).toBeUndefined()
      expect(splitDropTargetAt(offset, pane.x + pane.width, pane.y)).toBeUndefined()
      expect(splitDropTargetAt(offset, pane.x, pane.y + pane.height)).toBeUndefined()
    }
  })
})

describe('drop previews and operations', () => {
  const pane: SplitRect = { x: 100, y: 50, width: 200, height: 100 }

  it('previews the claimed half, or the whole pane for center', () => {
    expect(splitDropPreviewRect(pane, 'left')).toEqual({ x: 100, y: 50, width: 100, height: 100 })
    expect(splitDropPreviewRect(pane, 'right')).toEqual({ x: 200, y: 50, width: 100, height: 100 })
    expect(splitDropPreviewRect(pane, 'top')).toEqual({ x: 100, y: 50, width: 200, height: 50 })
    expect(splitDropPreviewRect(pane, 'bottom')).toEqual({ x: 100, y: 100, width: 200, height: 50 })
    expect(splitDropPreviewRect(pane, 'center')).toEqual(pane)
  })
})
