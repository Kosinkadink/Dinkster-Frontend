// @vitest-environment happy-dom

import { expect, it } from 'vitest'
import type { AppState } from '../src/app-state.js'
import type { DinksterDesktopBridge, UpdateRestart } from '../src/desktop-bridge.js'
import { listenForUpdateRestart } from '../src/update-restart.js'

it('keeps work open after a failed save or a later edit and ignores unrelated aborts', async () => {
  const tab = { id: 'one', store: { revision: 5 } }
  let dirty = true
  let fail = true
  const app = {
    tabs: { get: () => [tab] }, pages: { tabs: () => [] }, isTabDirty: () => dirty,
    prepareForReload: async () => {}, saveWorkflow: async () => { dirty = fail; return !fail },
  } as unknown as AppState
  let receive!: (request: UpdateRestart) => void
  let resolve!: (result: string) => void
  listenForUpdateRestart({
    onUpdateRestart: listener => { receive = listener; return () => {} },
    replyUpdateRestart: async reply => resolve(reply.result),
  } as DinksterDesktopBridge, new Set([app]))
  const send = (phase: UpdateRestart['phase'], attempt = 'one') => new Promise<string>(done => {
    resolve = done
    receive({ protocol: 1, phase, attempt, offerSha256: 'a'.repeat(64), version: '1.2.3', deadline: new Date(Date.now() + 60000).toISOString() })
  })
  expect(await send('prepare')).toBe('dirty')
  receive({ protocol: 1, phase: 'abort', attempt: 'other', offerSha256: 'a'.repeat(64), version: '1.2.3', deadline: new Date().toISOString() })
  expect(document.body.inert).toBe(true)
  expect(await send('save')).toBe('blocked')
  expect(document.body.inert).toBe(false)
  fail = false
  expect(await send('prepare', 'two')).toBe('dirty')
  expect(await send('save', 'two')).toBe('saved')
  tab.store.revision++
  expect(await send('commit', 'two')).toBe('blocked')
  expect(document.body.inert).toBe(false)
})
