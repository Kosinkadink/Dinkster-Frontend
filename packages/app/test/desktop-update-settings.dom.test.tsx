// @vitest-environment happy-dom

import { render } from 'solid-js/web'
import { afterEach, expect, it, vi } from 'vitest'
import { UpdatesView } from '../src/UpdatesView.js'
import type { DesktopInfo } from '../src/desktop-bridge.js'

let dispose: (() => void) | undefined
afterEach(() => { dispose?.(); document.body.replaceChildren(); vi.unstubAllGlobals() })
const button = (label: string) => [...document.querySelectorAll('button')].find(node => node.textContent === label)!

function desktop(current: DesktopInfo) {
  let receive!: (info: DesktopInfo) => void
  const check = vi.fn(async () => {})
  const toolsCheck = vi.fn(async () => {})
  const install = vi.fn(async () => {})
  const toolsInstall = vi.fn(async (_offer: string) => {})
  const download = vi.fn(async (_offer: string) => {})
  const automatic = vi.fn(async (_enabled: boolean) => {})
  vi.stubGlobal('dinksterDesktop', {
    locale: async () => 'en', info: async () => current,
    onInfo: (listener: typeof receive) => { receive = listener; return () => {} },
    checkForUpdates: check, checkForToolsUpdates: toolsCheck,
    installUpdate: install, downloadAndRestartToolsUpdate: toolsInstall, downloadUpdate: download,
    setAutomaticInstall: automatic,
    onUpdateRestart: () => () => {}, replyUpdateRestart: async () => {},
  })
  return { check, toolsCheck, install, toolsInstall, download, automatic, publish: (value: DesktopInfo) => { current = value; receive(value) } }
}

it('keeps checks metadata-only and requires manager review before download and restart', async () => {
  const current: DesktopInfo = { appVersion: '1.0', update: { state: 'available', version: '1.1', offerSha256: 'app-offer', detail: '' }, tools: { ownership: 'owned', runningVersion: '2.0', state: 'available', version: '2.1', offerSha256: 'manager-offer', detail: 'Adds safe restart recovery.' } }
  const native = desktop(current)
  let revision = () => 0
  dispose = render(() => <UpdatesView installations={value => { revision = value; return null }} />, document.body)
  // Check can be clicked before the initial Desktop inventory resolves.
  expect(button('Download and restart')).toBeUndefined()
  button('Check for updates').click()
  await vi.waitFor(() => expect(button('Review').disabled).toBe(false))
  expect(native.check).toHaveBeenCalledTimes(1)
  expect(native.toolsCheck).toHaveBeenCalledTimes(1)
  expect(revision()).toBe(1)
  expect(native.install).not.toHaveBeenCalled()
  expect(native.toolsInstall).not.toHaveBeenCalled()
  expect(native.download).not.toHaveBeenCalled()
  button('Review').click()
  expect(document.body.textContent).toContain('engines and node packs stay unchanged')
  expect(document.body.textContent).toContain('Adds safe restart recovery.')
  button('Download and restart').click()
  await vi.waitFor(() => expect(native.toolsInstall).toHaveBeenCalledWith('manager-offer'))
  expect(native.install).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(button('Download').disabled).toBe(false))
  button('Download').click()
  await vi.waitFor(() => expect(native.download).toHaveBeenCalledWith('app-offer'))
})

it('saves startup opt-in only after native persistence and leaves failed writes off', async () => {
  const current: DesktopInfo = { appVersion: '1.0', update: { state: 'idle', detail: '' } }
  const native = desktop(current)
  let finish!: () => void
  native.automatic.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  dispose = render(() => <UpdatesView installations={() => null} />, document.body)
  const toggle = () => document.querySelector<HTMLButtonElement>('[role="switch"]')!
  await vi.waitFor(() => expect(toggle().disabled).toBe(false))
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  toggle().click()
  expect(toggle().disabled).toBe(true)
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  finish()
  await vi.waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
  native.automatic.mockRejectedValueOnce(new Error('private native diagnostic'))
  toggle().click()
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull())
  expect(toggle().getAttribute('aria-checked')).toBe('true')
  expect(native.install).not.toHaveBeenCalled()
  expect(document.body.textContent).not.toContain('private native diagnostic')
})

it('shows browser host guidance without Desktop preferences or restart controls', () => {
  vi.stubGlobal('dinksterDesktop', undefined)
  dispose = render(() => <UpdatesView installations={() => null} />, document.body)
  expect(document.body.textContent).toContain('on the host that started Dinkster')
  expect(document.querySelector('[role="switch"]')).toBeNull()
  expect(button('Restart to update')).toBeUndefined()
  expect(button('Download and restart')).toBeUndefined()
})

it('drops stale manager consent and folds a bundled manager into the app without a duplicate action', async () => {
  const current: DesktopInfo = { appVersion: '1.0', update: { state: 'ready', version: '1.1', detail: '' }, tools: { ownership: 'owned', runningVersion: '2.0', state: 'available', version: '2.1', offerSha256: 'old-offer' } }
  const native = desktop(current)
  dispose = render(() => <UpdatesView installations={() => null} />, document.body)
  await vi.waitFor(() => expect(button('Review')).toBeDefined())
  button('Review').click()
  expect(button('Download and restart')).toBeDefined()
  native.publish({ ...current, tools: { ...current.tools!, offerSha256: 'new-offer' } })
  expect(button('Download and restart')).toBeUndefined()
  button('Review').click()
  native.publish({ ...current, tools: { ...current.tools!, offerSha256: 'new-offer', restartBlockedReason: 'Pending health' } })
  expect(button('Download and restart')).toBeUndefined()
  expect(button('Review')).toBeUndefined()
  expect(native.toolsInstall).not.toHaveBeenCalled()
  native.publish({ ...current, tools: { ownership: 'owned', runningVersion: '2.0', state: 'bundled', version: '2.1' } })
  expect(document.body.textContent).toContain('Includes installation manager 2.1')
  expect(button('Review')).toBeUndefined()
  expect(document.querySelector('ul[aria-label="Installation manager"]')).toBeNull()
})
