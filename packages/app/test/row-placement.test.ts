import { describe, expect, it } from 'vitest'
import { canvasColorLayout, canvasListLayout } from '@dinkster/ui'
import { rowPlacement, type RowBox } from '../src/editors/row-placement.js'

const row: RowBox = {
  rect: { x: 150, y: 400, width: 100, height: 20 }, look: 'original',
  nodeTop: 300, nodeBottom: 460, nodeLeft: 100, nodeRight: 350,
}
const canvas = (width: number, height: number) => ({ x: 0, y: 0, width, height })
const at = (scale: number) => ({ x: 0, y: 0, scale })

describe('rowPlacement', () => {
  it('joins facts to fields, including fields on shared lines', () => {
    for (const edges of [{ left: true, right: false }, { left: false, right: false }, { left: false, right: true }]) {
      const placement = rowPlacement({ ...row, sideEdges: edges }, at(1), canvas(800, 700), { width: 200, height: 120 })
      expect(placement).toMatchObject({ place: 'right', sideTop: 0 })
      expect(placement.sideLeft).toBeUndefined()
    }
    const left = rowPlacement(row, { x: 200, y: 0, scale: 1 }, canvas(600, 700), { width: 200, height: 120 })
    expect(left).toMatchObject({ place: 'left', sideTop: 0 })
    expect(left.sideLeft).toBeUndefined()
  })

  it('uses full-sized facts above the field when neither side fits, sliding sideways only as needed', () => {
    expect(rowPlacement(row, at(1), canvas(400, 700), { width: 200, height: 120 }))
      .toMatchObject({ place: 'above-field', sideLeft: 0, sideTop: -126 })
    expect(rowPlacement(row, at(1), canvas(300, 700), { width: 200, height: 120 }))
      .toMatchObject({ place: 'above-field', sideLeft: -50, sideTop: -126 })
    expect(rowPlacement(row, { x: 50, y: 0, scale: 1 }, canvas(499, 700), { width: 200, height: 120 }))
      .toMatchObject({ place: 'left', sideTop: 0 })
    expect(rowPlacement(row, { x: 49, y: 0, scale: 1 }, canvas(498, 700), { width: 200, height: 120 }))
      .toMatchObject({ place: 'above-field', sideLeft: 0, sideTop: -126 })
  })

  it('uses the space below its field when the full facts box does not fit above', () => {
    expect(rowPlacement(row, { x: 0, y: -274, scale: 1 }, canvas(300, 700), { width: 200, height: 120 }))
      .toMatchObject({ place: 'above-field', sideLeft: -50, sideTop: -126 })
    expect(rowPlacement(row, { x: 0, y: -275, scale: 1 }, canvas(300, 700), { width: 200, height: 120 }))
      .toMatchObject({ place: 'below-field', sideLeft: -50, sideTop: 26 })
    expect(rowPlacement(row, { x: 0, y: -275, scale: 1 }, { x: 0, y: 0.25, width: 300, height: 230 }, { width: 200, height: 120 }))
      .toMatchObject({ place: 'below-field', sideTop: 26, sideMaxHeight: 79.25 })
  })

  it('slides facts up at the bottom without flipping them above the field or moving the viewport', () => {
    const viewport = at(1)
    expect(rowPlacement(row, viewport, canvas(800, 490), { width: 200, height: 120 }))
      .toMatchObject({ place: 'right', sideTop: -30 })
    expect(rowPlacement(row, viewport, canvas(800, 490), { width: 200, height: 136 }))
      .toMatchObject({ place: 'right', sideTop: -46 })
    expect(viewport).toEqual({ x: 0, y: 0, scale: 1 })
  })

  it('scrolls facts taller than the canvas beside the node', () => {
    expect(rowPlacement(row, at(1), { x: 0, y: 380, width: 800, height: 90 }, { width: 200, height: 300 }))
      .toMatchObject({ place: 'right', sideTop: -20, sideMaxHeight: 90 })
  })

  it('keeps facts screen-sized at both zooms', () => {
    expect(rowPlacement(row, at(2), canvas(1500, 2000), { width: 200, height: 120 }))
      .toMatchObject({ place: 'right', sideTop: 0, rowScale: 2, screen: { width: 200, height: 40 } })
    expect(rowPlacement(row, at(0.5), canvas(800, 300), { width: 100, height: 120 }))
      .toMatchObject({ place: 'right', sideLeft: 106, sideTop: -20, rowScale: 1, screen: { width: 100, height: 20 } })
  })

  it('keeps the editable field inside the visible canvas', () => {
    expect(rowPlacement(row, at(1), { x: 0, y: 410, width: 800, height: 400 }, { width: 200, height: 120 }))
      .toMatchObject({ place: 'right', sideTop: 0, screen: { y: 410 } })
    expect(rowPlacement(row, at(1), { x: 0, y: 470, width: 800, height: 400 }, { width: 200, height: 120 }))
      .toMatchObject({ place: 'right', sideTop: 0, screen: { y: 470 } })
  })

  it('puts facts under the whole open picker or list, not over its controls', () => {
    const field = { x: 20, y: 40, width: 240, height: 26 }
    const facts = { width: 200, height: 84 }
    const color = canvasColorLayout(field, canvas(300, 500), 210, facts, 0.5)
    const list = canvasListLayout(field, canvas(300, 500), 210, facts, 0.5)
    for (const layout of [color, list]) {
      expect(layout).toMatchObject({ place: 'below-field', rowTop: 40, sideTop: 236, sideHidden: false })
      expect(layout.sideLeft).toBeUndefined()
    }
    expect(canvasColorLayout(field, canvas(300, 330), 210, facts, 0.5))
      .toMatchObject({ rowTop: 10, sideTop: 236, sideHidden: false })
    expect(canvasColorLayout(field, canvas(300, 319), 210, facts, 0.5))
      .toMatchObject({ sideHidden: true })
  })

  it('holds the opened block and its facts while the picker help or list changes', () => {
    const field = { x: 20, y: 40, width: 240, height: 26 }
    const facts = { width: 200, height: 84 }
    const color = canvasColorLayout(field, canvas(300, 330), 210, facts, 0.5)
    expect(canvasColorLayout(field, canvas(300, 330), 210, { ...facts, height: 50 }, 0.5, undefined, color))
      .toMatchObject({ rowTop: 10, sideTop: 236, place: 'below-field', sideHidden: false })
    const list = canvasListLayout(field, canvas(300, 330), 210, facts, 0.5)
    expect(canvasListLayout(field, canvas(300, 330), 90, facts, 0.5, undefined, list))
      .toMatchObject({ rowTop: 10, sideTop: 236, place: 'below-field', sideHidden: false })
  })

  it('keeps a newly appearing list refusal inside the canvas without moving its controls', () => {
    const field = { x: 850, y: 120, width: 240, height: 26 }
    for (const scale of [0.7, 2]) {
      const opening = canvasListLayout(field, canvas(1128, 800), 150, { width: 0, height: 0 }, scale)
      expect(opening.place).toBe('right')
      const refused = canvasListLayout(field, canvas(1128, 800), 150, { width: 230, height: 84 }, scale, undefined, opening)
      expect(refused).toMatchObject({ place: 'left', rowTop: opening.rowTop, listPlace: opening.listPlace, sideHidden: false })
      expect(refused.sideLeft).toBeUndefined()
      expect(refused.sideTop).toBe(0)
    }
  })
})
