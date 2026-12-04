/**
 * The Preview node draws a value by its kind: what the facts line and the
 * preview area say for kinds without a picture, and which values have
 * nothing to draw.
 */
import { registerCatalog } from '@dinkster/core'
import { beforeAll, describe, expect, it } from 'vitest'
import english from '../src/locales/en.json'
import { drawnAsMedia, valueViewOf } from '../src/value-preview.js'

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
      content: { kind: 'message', message: 'Nothing to show.', empty: true }, caption: 'list of 0 images',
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
    expect(drawnAsMedia('AUDIO', { meta: { duration: 0 } })).toBe(false)
    expect(drawnAsMedia('LATENT')).toBe(false)
  })
})
