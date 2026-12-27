// @vitest-environment happy-dom

import { render } from 'solid-js/web'
import { afterEach, expect, it, vi } from 'vitest'
import { DesktopUpdateSettings } from '../src/DesktopUpdateSettings.js'
import type { DesktopInfo } from '../src/desktop-bridge.js'

let dispose: (() => void) | undefined
afterEach(() => { dispose?.(); document.body.replaceChildren(); vi.unstubAllGlobals() })
const button = (label: string, parent: ParentNode = document) => [...parent.querySelectorAll('button')].find(node => node.textContent === label)!

it('keeps Desktop opt-in off until saved, preserves Later and separates explicit Home tools actions', async () => {
  let current: DesktopInfo = { appVersion: '1.0', update: { state: 'ready', version: '1.1', detail: '' }, tools: { runningVersion: '2.0', state: 'idle' } }
  let receive!: (info: DesktopInfo) => void
  let save!: () => void
  const automatic = vi.fn(() => new Promise<void>(resolve => { save = resolve }))
  const desktopCheck = vi.fn(async () => {})
  const desktopInstall = vi.fn(async () => {})
  const toolsCheck = vi.fn(async () => {})
  const toolsInstall = vi.fn(async () => {})
  vi.stubGlobal('dinksterDesktop', {
    locale: async () => 'en', info: async () => current,
    onInfo: (listener: typeof receive) => { receive = listener; return () => {} },
    setAutomaticInstall: automatic, checkForUpdates: desktopCheck, installUpdate: desktopInstall,
    checkForToolsUpdates: toolsCheck, installToolsUpdate: toolsInstall,
    onUpdateRestart: () => () => {}, replyUpdateRestart: async () => {},
  })
  dispose = render(() => <DesktopUpdateSettings />, document.body)
  const toggle = () => document.querySelector<HTMLButtonElement>('[role="switch"]')!
  await vi.waitFor(() => expect(toggle().disabled).toBe(false))
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  expect(automatic).not.toHaveBeenCalled()
  expect(toolsInstall).not.toHaveBeenCalled()
  button('Later').click()
  expect(document.body.textContent).toContain('Version 1.1 is ready.')
  expect(button('Restart to update')).toBeUndefined()
  expect(desktopInstall).not.toHaveBeenCalled()
  toggle().click()
  expect(toggle().disabled).toBe(true)
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  expect(automatic).toHaveBeenCalledWith(true)
  save()
  await vi.waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
  expect(desktopInstall).not.toHaveBeenCalled()
  const toolsRow = () => [...document.querySelectorAll('.dinkster-setting-row')].find(row => row.textContent?.includes('Shared Home tools (Stable)'))!
  button('Check for updates', toolsRow()).click()
  await vi.waitFor(() => expect(toolsCheck).toHaveBeenCalledTimes(1))
  expect(desktopCheck).not.toHaveBeenCalled()
  current = { ...current, automaticInstall: true, tools: { runningVersion: '2.0', version: '2.1', state: 'ready' } }
  receive(current)
  await vi.waitFor(() => expect(button('Restart to update', toolsRow()).disabled).toBe(false))
  expect(toolsRow().textContent).toContain('Running version 2.0')
  expect(toolsRow().textContent).toContain('Offered version 2.1')
  expect(toolsInstall).not.toHaveBeenCalled()
  button('Restart to update', toolsRow()).click()
  await vi.waitFor(() => expect(toolsInstall).toHaveBeenCalledTimes(1))
  expect(desktopInstall).not.toHaveBeenCalled()
  expect(current.update.state).toBe('ready')
})

it('leaves a failed opt-in off and reports tools failures without native diagnostics', async () => {
  let receive!: (info: DesktopInfo) => void
  const current: DesktopInfo = { appVersion: '1.0', update: { state: 'idle', detail: '' }, tools: { runningVersion: '2.0', state: 'idle' } }
  vi.stubGlobal('dinksterDesktop', {
    locale: async () => 'en', info: async () => current,
    onInfo: (listener: typeof receive) => { receive = listener; return () => {} },
    checkForUpdates: async () => {}, checkForToolsUpdates: async () => {},
    setAutomaticInstall: async () => { throw new Error('private native diagnostic') },
  })
  dispose = render(() => <DesktopUpdateSettings />, document.body)
  const toggle = document.querySelector<HTMLButtonElement>('[role="switch"]')!
  await vi.waitFor(() => expect(toggle.disabled).toBe(false))
  toggle.click()
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('Could not save'))
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  receive({ ...current, tools: { runningVersion: '2.0', state: 'failed' } })
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('Home tools could not update')
  expect(document.body.textContent).not.toContain('private native diagnostic')
})

it('hides unsupported settings and refuses tools restart without the shared restart participant', async () => {
  let receive!: (info: DesktopInfo) => void
  const current: DesktopInfo = { appVersion: '1.0', update: { state: 'idle', detail: '' } }
  vi.stubGlobal('dinksterDesktop', {
    locale: async () => 'en', info: async () => current,
    onInfo: (listener: typeof receive) => { receive = listener; return () => {} },
    checkForUpdates: async () => {}, checkForToolsUpdates: async () => {}, installToolsUpdate: async () => {},
  })
  dispose = render(() => <DesktopUpdateSettings />, document.body)
  await vi.waitFor(() => expect(document.body.textContent).toContain('Dinkster Desktop 1.0'))
  expect(document.querySelector('[role="switch"]')).toBeNull()
  expect(document.body.textContent).not.toContain('Shared Home tools')
  receive({ ...current, tools: { runningVersion: '2.0', state: 'ready', version: '2.1' } })
  expect(document.body.textContent).toContain('Offered version 2.1')
  expect(button('Restart to update')).toBeUndefined()
})
