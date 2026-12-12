/**
 * The Preview node draws a value by its kind: what the facts line and the
 * preview area say for kinds without a picture, and which values have
 * nothing to draw.
 */
import { registerCatalog } from '@dinkster/core'
import { beforeAll, describe, expect, it } from 'vitest'
import english from '../src/locales/en.json'
import { drawnAsMedia, pointsViewOf, regionsViewOf, valueViewOf } from '../src/value-preview.js'

beforeAll(() => registerCatalog('en', english))

describe('valueViewOf', () => {
  it('states a tensor kind and its size, not the pack that made it', () => {
    const view = valueViewOf({ typeId: 'LATENT', meta: { 'producer.pack': 'dinkster-utilities', shape: [2, 64, 216] } }, undefined)
    expect(view.caption).toBe('latent')
    expect(view.content).toEqual({
      kind: 'facts',
      rows: [['kind', 'latent'], ['size', '2 x 64 x 216']],
      message: 'There is no picture for this kind.',
    })
  })

  it('says there is nothing to show for empty text, an empty list and silent sound', () => {
    expect(valueViewOf({ typeId: 'STRING', value: '' }, undefined)).toEqual({
      content: { kind: 'message', message: 'Nothing to show.', empty: true }, caption: 'text, 0 characters',
    })
    expect(valueViewOf({ typeId: 'list<IMAGE>', length: 0 }, undefined)).toEqual({
      content: { kind: 'message', message: 'Nothing to show.', empty: true }, caption: '0 images',
    })
    expect(valueViewOf({ typeId: 'MASK', meta: { shape: [0, 64, 96] } }, undefined)).toEqual({
      content: { kind: 'message', message: 'Nothing to show.', empty: true }, caption: '0 masks',
    })
    expect(valueViewOf({ typeId: 'AUDIO', meta: { duration: 0, sample_rate: 44100 } }, undefined)).toEqual({
      content: { kind: 'message', message: 'Nothing to show.', empty: true }, caption: 'audio, 0:00',
    })
  })

  it('draws json as a tree with a json caption and empty json as nothing', () => {
    expect(valueViewOf({ typeId: 'ARRAY' }, undefined, { json: [{ type: 'obj' }] })).toEqual({
      content: { kind: 'json', json: [{ type: 'obj' }] }, caption: 'json',
    })
    expect(valueViewOf({ typeId: 'DICT' }, undefined, { json: {} }).content).toEqual({ kind: 'message', message: 'Nothing to show.', empty: true })
  })
})

describe('drawnAsMedia', () => {
  it('sends pictures, masks, sound and video to the media path unless there is nothing to draw', () => {
    expect(drawnAsMedia('IMAGE')).toBe(true)
    expect(drawnAsMedia('list<MASK>', { length: 3 })).toBe(true)
    expect(drawnAsMedia('AUDIO', { meta: { duration: 1.5 } })).toBe(true)
    expect(drawnAsMedia('list<IMAGE>', { length: 0 })).toBe(false)
    expect(drawnAsMedia('IMAGE', { meta: { shape: [0, 64, 96, 3] } })).toBe(false)
    expect(drawnAsMedia('IMAGE', { meta: { shape: [1, 64, 96, 3] } })).toBe(true)
    expect(drawnAsMedia('VIDEO', { meta: { effective: { frame_count: 0 } } })).toBe(false)
    expect(drawnAsMedia('AUDIO', { meta: { duration: 0 } })).toBe(false)
    expect(drawnAsMedia('LATENT')).toBe(false)
  })
})

describe('regionsViewOf', () => {
  const sign = { box: { x: 160, y: 160, width: 500, height: 150 }, label: 'red neon sign', score: 0.9234567, id: null,
    mask: { kind: 'packed', shape: [750, 1000], data: 'AA==' }, properties: { text: 'OPEN', colors: ['#ff2200', '#ffd0c0'], font_size: 12 } }
  const door = { box: { x: 420, y: 420, width: 260, height: 320 }, label: '', score: null, id: null, mask: null, properties: {} }

  it('lists every frame of regions with their label, full score, mask and properties, colours as swatches', () => {
    const view = regionsViewOf({ frames: [[sign, door], [door]], image_size: [750, 1000] })
    expect(view?.caption).toBe('2 regions on 1000 x 750')
    expect(view?.content).toEqual({ kind: 'regions', frame: { width: 1000, height: 750 }, frames: [[{
      box: sign.box, label: 'red neon sign', score: 0.9234567, mask: sign.mask,
      properties: [['text', '"OPEN"'], ['colors', { colors: ['#ff2200', '#ffd0c0'] }], ['font size', '12']],
    }, { box: door.box, properties: [] }], [{ box: door.box, properties: [] }]] })
  })

  it('sizes the frame from the background, else the boxes, when the regions do not say what they were made for', () => {
    const picture = async () => undefined
    const on = regionsViewOf({ frames: [[door]], image_size: null }, { width: 1280, height: 720, picture })
    expect(on?.caption).toBe('1 region')
    expect(on?.content).toMatchObject({ kind: 'regions', frame: { width: 1280, height: 720 }, background: picture })
    expect(regionsViewOf({ frames: [[door]], image_size: null })?.content).toMatchObject({ frame: { width: 680, height: 740 } })
    expect(regionsViewOf({ frames: [[]], image_size: [64, 64] })?.content).toEqual({ kind: 'message', message: 'Nothing to show.', empty: true })
    expect(regionsViewOf({ frames: [[{ box: { x: 1 } }]] })).toBeUndefined()
  })
})

describe('pointsViewOf', () => {
  it('keeps a hidden point\'s number and counts the largest frame', () => {
    const view = pointsViewOf({ width: 200, height: 50, frames: [
      [{ x: -1.5, y: 2, visible: true }, { x: 3, y: 4, visible: false }],
      [],
      [{ x: 5, y: 6, visible: true }, { x: 7, y: 8, visible: true }, { x: 9, y: 10, visible: true }],
    ] })
    expect(view?.caption).toBe('3 points on 200 x 50')
    expect(view?.content).toEqual({ kind: 'points', frame: { width: 200, height: 50 }, frames: [
      [{ x: -1.5, y: 2 }, undefined], [], [{ x: 5, y: 6 }, { x: 7, y: 8 }, { x: 9, y: 10 }],
    ] })
    expect(pointsViewOf({ width: 200, height: 50, frames: [[]] })?.content).toEqual({ kind: 'message', message: 'Nothing to show.', empty: true })
    expect(pointsViewOf({ width: 0, height: 50, frames: [] })).toBeUndefined()
  })
})
