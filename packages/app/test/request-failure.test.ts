import { expect, it } from 'vitest'
import { RequestFailure } from '@dinkster/client'
import { registerCatalog } from '@dinkster/core'
import english from '../src/locales/en.json'
import { failureMessage } from '../src/request-failure.js'

it('separates a failure summary from its reason without doubling punctuation or standalone reasons', () => {
  registerCatalog('en', english)
  const error = new RequestFailure('GET', '/api/mounts', 503)
  for (const summary of ['Could not count images', 'Could not count images.']) {
    expect(failureMessage(error, summary)).toBe('Could not count images. The engine reported an error.')
  }
  expect(failureMessage(error, 'Files unavailable!')).toBe('Files unavailable! The engine reported an error.')
  expect(failureMessage(error, 'Files unavailable?')).toBe('Files unavailable? The engine reported an error.')
  expect(failureMessage(error)).toBe('The engine reported an error.')
  expect(failureMessage(error, '')).toBe('The engine reported an error.')
  expect(failureMessage(new Error('Unreadable'), 'Could not count images')).toBe('Could not count images')
  expect(failureMessage(new RequestFailure('GET', '/api/mounts', 503, 'The library is still in use'), 'Could not load files'))
    .toBe('The library is still in use')
})
