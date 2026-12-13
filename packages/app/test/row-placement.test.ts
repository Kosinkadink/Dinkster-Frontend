import { describe, expect, it } from 'vitest'
import { rowPlacement, type RowBox } from '../src/editors/row-placement.js'

const row: RowBox = {
  rect: { x: 150, y: 400, width: 100, height: 20 }, look: 'original',
  nodeTop: 300, nodeBottom: 460, nodeLeft: 100, nodeRight: 350,
}
const canvas = (width: number, height: number) => ({ x: 0, y: 0, width, height })
const at = (scale: number) => ({ x: 0, y: 0, scale })

describe('rowPlacement', () => {
  it('puts facts outside the whole node, including fields on shared lines', () => {
    for (const edges of [{ left: true, right: false }, { left: false, right: false }, { left: false, right: true }]) {
      expect(rowPlacement({ ...row, sideEdges: edges }, at(1), canvas(800, 700), { width: 200, height: 120 }))
        .toMatchObject({ place: 'right', sideLeft: 206, sideTop: 0 })
    }
    expect(rowPlacement(row, { x: 200, y: 0, scale: 1 }, canvas(700, 700), { width: 200, height: 120 }))
      .toMatchObject({ place: 'left', sideLeft: -256, sideTop: 0 })
  })

  it('uses full-sized facts above the field when neither side fits, sliding sideways only as needed', () => {
    expect(rowPlacement(row, at(1), canvas(500, 700), { width: 200, height: 120 }))
      .toMatchObject({ place: 'above-field', sideLeft: 0, sideTop: -126 })
    expect(rowPlacement(row, at(1), canvas(300, 700), { width: 200, height: 120 }))
      .toMatchObject({ place: 'above-field', sideLeft: -50, sideTop: -126 })
    expect(rowPlacement(row, { x: 106, y: 0, scale: 1 }, canvas(500, 700), { width: 200, height: 120 }))
      .toMatchObject({ place: 'left', sideLeft: -256, sideTop: 0 })
    expect(rowPlacement(row, { x: 105, y: 0, scale: 1 }, canvas(500, 700), { width: 200, height: 120 }))
      .toMatchObject({ place: 'above-field', sideLeft: 0, sideTop: -126 })
  })

  it('uses the space below its field when the full facts box does not fit above', () => {
    expect(rowPlacement(row, { x: 0, y: -274, scale: 1 }, canvas(300, 700), { width: 200, height: 120 }))
      .toMatchObject({ place: 'above-field', sideLeft: -50, sideTop: -126 })
    expect(rowPlacement(row, { x: 0, y: -275, scale: 1 }, canvas(300, 700), { width: 200, height: 120 }))
      .toMatchObject({ place: 'below-field', sideLeft: -50, sideTop: 26 })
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

  it('keeps facts screen-sized at both zooms and locates them from the node edge', () => {
    expect(rowPlacement(row, at(2), canvas(1500, 2000), { width: 200, height: 120 }))
      .toMatchObject({ place: 'right', sideLeft: 406, sideTop: 0, rowScale: 2, screen: { width: 200, height: 40 } })
    expect(rowPlacement(row, at(0.5), canvas(800, 300), { width: 100, height: 120 }))
      .toMatchObject({ place: 'right', sideLeft: 106, sideTop: -20, rowScale: 1, screen: { width: 100, height: 20 } })
  })

  it('keeps the editable field inside the visible canvas', () => {
    expect(rowPlacement(row, at(1), { x: 0, y: 410, width: 800, height: 400 }, { width: 200, height: 120 }))
      .toMatchObject({ place: 'right', sideTop: 0, screen: { y: 410 } })
    expect(rowPlacement(row, at(1), { x: 0, y: 470, width: 800, height: 400 }, { width: 200, height: 120 }))
      .toMatchObject({ place: 'right', sideTop: 0, screen: { y: 470 } })
  })
})
