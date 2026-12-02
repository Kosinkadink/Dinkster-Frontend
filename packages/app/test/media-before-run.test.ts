import { describe, expect, it } from 'vitest'
import { applyMediaEdits, pickFrames } from '../src/media-before-run.js'

describe('media before a run', () => {
  it('keeps the frames and the part of each frame that a run keeps', () => {
    // 12 frames at 4 fps. Trim 0.5 s for 2 s, then 0.25 s for 1 s: a run adds
    // the starts and replaces the length, keeping times 0.75 to 1.75, frames
    // 3 to 6. Three evenly spaced of those four are positions 0, 1 and 3.
    // Edges in percent of 10 x 8 keep x 1..8 and y 2..8; a multiple of 4
    // shrinks that toward its middle to x 2..6 and y 3..7. The second crop
    // keeps the right half of that, 2 px from x 4. The same numbers are
    // checked against the Crop node in dinkster-nodes.
    const edited = applyMediaEdits({ width: 10, height: 8, duration: 3, fps: 4 }, [
      { kind: 'trim', unit: 'time', start: 0.5, length: 2 },
      { kind: 'trim', unit: 'time', start: 0.25, length: 1 },
      { kind: 'frames', start: 0, count: 0, pick: { kind: 'evenly-spaced', count: 3 }, fps: 0, width: 0, height: 0 },
      { kind: 'crop', setBy: 'edges', unit: 'percent', numbers: [10, 25, 20, 0], multipleOf: 4 },
      { kind: 'crop', setBy: 'rectangle', unit: 'pixels', numbers: [2, 0, 2, 4], multipleOf: 1 },
    ])
    expect(edited).toEqual({ width: 2, height: 4, box: { x: 4, y: 3, width: 2, height: 4 }, frames: [3, 4, 6], fps: 3 })
    // Worked out separately from the seeded selection published on video nodes (#1963).
    expect(pickFrames(10, { kind: 'random', count: 3, seed: 5 })).toEqual([2, 3, 7])
    expect(pickFrames(10, { kind: 'random', count: 4, seed: -7 })).toEqual([0, 2, 5, 6])
    expect(applyMediaEdits({ width: 10, height: 8 }, [
      { kind: 'crop', setBy: 'edges', unit: 'percent', numbers: [60, 0, 50, 0], multipleOf: 1 },
    ])).toBe('the crop keeps nothing of the 10 x 8 picture')
  })
})
