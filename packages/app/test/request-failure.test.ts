import { expect, it } from 'vitest'
import { RequestFailure } from '@dinkster/client'
import { registerCatalog } from '@dinkster/core'
import english from '../src/locales/en.json'
import { failureMessage, pageLoadFailure } from '../src/request-failure.js'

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

it('preserves caller-owned page failure punctuation without exposing or punctuating server details', () => {
  registerCatalog('en', english)
  const error = new RequestFailure('GET', '/api/projects', 503, 'private server diagnostic')
  expect(pageLoadFailure(error, english['projects.unreadable'])).toMatchObject({ message: 'Could not load projects.', retryable: true })
  expect(pageLoadFailure(error, 'Caller diagnostic without a stop')).toMatchObject({ message: 'Caller diagnostic without a stop', retryable: true })
  expect(pageLoadFailure(error, '\u65e0\u6cd5\u8bfb\u53d6\u5b89\u88c5\u3002').message).toBe('\u65e0\u6cd5\u8bfb\u53d6\u5b89\u88c5\u3002')
  expect(pageLoadFailure(new RequestFailure('GET', '/api/projects', 403), 'Could not load projects.'))
    .toMatchObject({ message: 'You do not have access.', retryable: false })
  expect(failureMessage(new RequestFailure('GET', '/api/projects', 503, 'The library is still in use: try later'), 'Could not load projects.'))
    .toBe('The library is still in use: try later')
})
