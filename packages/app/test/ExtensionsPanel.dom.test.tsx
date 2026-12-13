// @vitest-environment happy-dom

import { createMenuRegistry, ExtensionHost, registerCatalog, setLocale, type DeploymentPolicy, type Diagnostic } from '@dinkster/core'
import { createWidgetRegistry } from '@dinkster/widgets'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExtensionsPanel } from '../src/ExtensionsPanel.js'

const flush = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve() }

function host(policy?: DeploymentPolicy) {
  return new ExtensionHost({
    menus: createMenuRegistry(), widgets: createWidgetRegistry(), registerSetting: () => () => {},
    ...(policy === undefined ? {} : { policy }),
  })
}

function mount(extensionHost = host(), showProblem?: (diagnostic: Diagnostic) => void) {
  const root = document.createElement('div')
  document.body.append(root)
  const unmount = render(() => <ExtensionsPanel host={extensionHost} {...(showProblem === undefined ? {} : { showProblem })} />, root)
  return { extensionHost, root, unmount }
}

afterEach(() => {
  setLocale('en')
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('ExtensionsPanel', () => {
  it('hides features while their pack is off and restores their individual preferences', async () => {
    const { extensionHost, root } = mount()
    extensionHost.register({ id: 'fixture', displayName: 'Fixture pack', contributions: [
      { id: 'fixture.first', category: 'setting', label: 'First feature' },
      { id: 'fixture.second', category: 'setting', label: 'Second feature' },
    ] }, (api) => {
      for (const id of ['fixture.first', 'fixture.second']) api.setting(id, {
        id, name: id, type: 'boolean', defaultValue: true,
      })
    })
    await flush()
    const switches = () => [...root.querySelectorAll<HTMLButtonElement>('[role="switch"]')]
    switches()[2]!.click()
    await flush()
    switches()[0]!.click()
    await flush()
    expect(switches()).toHaveLength(1)
    expect(root.textContent).not.toContain('First feature')
    switches()[0]!.click()
    await flush()
    expect(switches().map((control) => control.getAttribute('aria-checked'))).toEqual(['true', 'true', 'false'])
    expect(extensionHost.packs()[0]!.contributions.map((feature) => feature.active)).toEqual([true, false])
  })

  it('shows failures and policy restrictions without unusable switches', async () => {
    const failed = host()
    const failure = mount(failed, () => {})
    failed.register({ id: 'failed', contributions: [{ id: 'failed.setting', category: 'setting' }] }, () => {
      throw new Error('Activation failed')
    })
    const blocked = host({ deny: ['blocked'] })
    const policy = mount(blocked)
    blocked.register({ id: 'blocked', contributions: [{ id: 'blocked.setting', category: 'setting' }] }, (api) =>
      api.setting('blocked.setting', { id: 'blocked.setting', name: 'Blocked setting', type: 'boolean', defaultValue: true }))
    await flush()
    expect(failure.root.querySelector('[role="switch"]')).toBeNull()
    expect(failure.root.textContent).toContain('Could not start.')
    expect(failure.root.querySelector('button')?.textContent).toBe('Show in Problems')
    expect(policy.root.querySelector('[role="switch"]')).toBeNull()
    expect(policy.root.textContent).toContain('Turned off for this installation')
  })

  it('relabels mounted controls without changing author names, focus or preferences', async () => {
    registerCatalog('de-DE', { 'extensions.action.enablePack': 'Paket {id}', 'extensions.action.enableContribution': 'Funktion {id}' })
    const { extensionHost, root } = mount()
    extensionHost.register({ id: 'raw.pack', displayName: 'Raw pack', contributions: [
      { id: 'raw.pack.setting', category: 'setting', label: 'Raw feature' },
    ] }, (api) => api.setting('raw.pack.setting', { id: 'raw.pack.setting', name: 'Raw setting', type: 'boolean', defaultValue: true }))
    await flush()
    const control = root.querySelector<HTMLButtonElement>('[role="switch"]')!
    control.focus()
    setLocale('de-DE')
    await flush()
    expect(control.getAttribute('aria-label')).toBe('Paket Raw pack')
    expect(root.textContent).toContain('Raw feature')
    expect(document.activeElement).toBe(control)
    expect(control.getAttribute('aria-checked')).toBe('true')
  })
})
