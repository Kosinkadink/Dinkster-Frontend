import { expect, it } from 'vitest'
import { RequestFailure, RuntimeSettingsError } from '@dinkster/client'
import { registerCatalog, setLocale, t } from '@dinkster/core'
import english from '../src/locales/en.json'
import chinese from '../src/locales/zh.json'
import { appFailure, AppFailureError, failureMessage, pageLoadFailure, type AppFailure } from '../src/request-failure.js'

it('retains keyed failures and classifies request authority before remote prose without exposing response bodies', () => {
  const cause = new Error('technical recording diagnostic')
  const refusal: AppFailure = { key: 'storagePanel.delete.usedBy', params: { projects: 'Studio' }, retryable: false, cause }
  const thrown = new AppFailureError(refusal)
  expect(thrown.cause).toBe(cause)
  expect(appFailure(thrown)).toBe(refusal)
  const classified = appFailure(cause, 'storagePanel.delete.usedBy', { projects: 'Studio' })
  expect(classified).toEqual({ ...refusal, retryable: true })
  registerCatalog('zh', chinese)
  setLocale('zh')
  try { expect(t(classified.key, classified.params)).toBe(chinese['storagePanel.delete.usedBy'].replace('{projects}', 'Studio')) }
  finally { setLocale('en') }

  for (const [status, code, key, retryable] of [
    [401, undefined, 'request.reason.access', false],
    [403, 'capability-required', 'request.reason.access', false],
    [409, 'capability-required', 'request.reason.access', false],
    [404, undefined, 'request.failure', false],
    [409, undefined, 'request.failure', false],
    [429, undefined, 'request.failure', true],
    [503, undefined, 'request.reason.server', true],
    [undefined, undefined, 'request.reason.unanswered', true],
  ] as const) {
    const error = new RequestFailure('DELETE', '/api/mounts/outputs', status, 'private remote diagnostic', undefined, code, { secret: 'not for display' })
    expect(appFailure(error)).toEqual({ key, retryable, detail: error.message, cause: error })
    expect(appFailure(error, 'collection.state.failed', { source: 'Runs' })).toEqual({
      key: key === 'request.reason.access' ? key : 'collection.state.failed',
      ...(key === 'request.reason.access' ? {} : { params: { source: 'Runs' } }),
      retryable, detail: error.message, cause: error,
    })
    expect(appFailure(error).detail).not.toContain('private')
  }
  expect(appFailure(new RuntimeSettingsError(403, undefined))).toMatchObject({ key: 'request.reason.access', retryable: false })
  expect(appFailure(new DOMException('timeout diagnostic', 'TimeoutError'))).toMatchObject({ key: 'request.reason.unanswered', retryable: true })
})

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
    .toBe('Could not load files. The engine reported an error.')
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
    .toBe('Could not load projects. The engine reported an error.')
})
