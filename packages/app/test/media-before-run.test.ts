import { describe, expect, it } from 'vitest'
import { applyMediaEdits } from '../src/media-before-run.js'

describe('media before a run', () => {
  it('keeps the part of a file that a run of Trim Video then Crop keeps', () => {
    // Edges in percent of 10 x 8: 1 px left, 2 px top, 2 px right, nothing at
    // the bottom keeps x 1..8 and y 2..8 (7 x 6). A multiple of 4 shrinks it
    // toward its middle to x 2..6 and y 3..7. The second crop then keeps the
    // right half of that, 2 px from x 4. The same numbers are checked against
    // the Crop node in dinkster-nodes.
    const edited = applyMediaEdits({ width: 10, height: 8, duration: 3, fps: 4 }, [
      { kind: 'trim', unit: 'frames', start: 2, length: 4 },
      { kind: 'crop', setBy: 'edges', unit: 'percent', numbers: [10, 25, 20, 0], multipleOf: 4 },
      { kind: 'crop', setBy: 'rectangle', unit: 'pixels', numbers: [2, 0, 2, 4], multipleOf: 1 },
    ])
    expect(edited).toEqual({ width: 2, height: 4, box: { x: 4, y: 3, width: 2, height: 4 }, start: 0.5, duration: 1, every: 1 })
    expect(applyMediaEdits({ width: 10, height: 8 }, [
      { kind: 'crop', setBy: 'edges', unit: 'percent', numbers: [60, 0, 50, 0], multipleOf: 1 },
    ])).toBe('the crop keeps nothing of the 10 x 8 picture')
  })
})
