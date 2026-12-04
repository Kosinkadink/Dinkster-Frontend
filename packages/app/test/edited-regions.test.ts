import { describe, expect, it } from 'vitest'
import { changeRegion, editableRegions, writeRegions } from '../src/edited-regions.js'

describe('editing regions', () => {
  it('retains masks and unrelated metadata except on the box whose geometry changes', () => {
    const masked = { box: { x: 13, y: 29, width: 47, height: 61 }, label: 'sign', score: 0.83,
      id: 'tracked-sign', mask: { kind: 'packed', shape: [2, 3], data: 'rA==' },
      properties: { text: 'shop', colors: ['#123456'], custom: { source: 'detector' } } }
    const background = { ...masked, id: 'background', box: { x: 0, y: 0, width: 640, height: 480 } }
    const regions = editableRegions({ frames: [[background, masked], [background]], image_size: [480, 640] })!
    const renamed = changeRegion(regions[1]!, { label: 'new sign', text: 'open' })
    expect(renamed).toEqual({ ...masked, label: 'new sign', properties: { ...masked.properties, text: 'open' } })
    expect(changeRegion(regions[1]!, { x: 13, y: 29, width: 47, height: 61 })).toEqual(masked)
    const moved = changeRegion(regions[1]!, { y: 31 })
    expect(writeRegions([moved, regions[0]!.record], { width: 640, height: 480 })).toEqual({
      frames: [[{ ...masked, box: { ...masked.box, y: 31 }, mask: null }, background]], image_size: [480, 640],
    })
    expect(masked.mask.data).toBe('rA==')
    expect(editableRegions({ frames: [[]], image_size: [480, 640] })).toEqual([])
    expect(editableRegions({ frames: [], image_size: null })).toEqual([])
  })
})
