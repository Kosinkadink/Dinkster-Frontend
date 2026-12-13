import { describe, expect, it } from 'vitest'
import { changeRegion, editableRegions, regionsInput, writeRegions } from '../src/edited-regions.js'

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

  it('reads only frame zero of legacy boxes and normalizes element coordinates against the chosen frame', () => {
    const frame = { width: 640, height: 480 }
    const first = { x: 17, y: 29, width: -11, height: 31, metadata: { desc: 'sign', text: 'open', palette: ['#123456'] } }
    expect(regionsInput([[first], [{ x: 101, y: 103, width: 107, height: 109 }]], frame)).toEqual({
      frames: [[{ box: { x: 6, y: 29, width: 11, height: 31 }, label: 'sign', score: null, id: null, mask: null,
        properties: { text: 'open', colors: ['#123456'] } }]], image_size: [480, 640],
    })
    expect(regionsInput(JSON.stringify([{ bbox: [750, 625, 125, 250], desc: 'door' }]), frame)).toEqual({
      frames: [[{ box: { x: 160, y: 60, width: 240, height: 300 }, label: 'door', score: null, id: null, mask: null, properties: {} }]],
      image_size: [480, 640],
    })
  })
})
