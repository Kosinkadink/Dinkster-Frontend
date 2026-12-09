// @vitest-environment happy-dom

import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MissingAsset } from '@dinkster/client'
import { setLocale } from '@dinkster/core'
import { AppState } from '../src/app-state.js'
import { AssetConsentDialog } from '../src/AssetConsentDialog.js'
import '../src/locale.js'

const digest = (character: string) => `blake3:${character.repeat(64)}`
const asset: MissingAsset = {
  digest: digest('a'),
  name: 'Fixture model',
  status: 'missing',
  sources: ['https://models.example/fixture'],
  fetchable: true,
}

const mountConsent = (request: Parameters<AppState['assetConsent']['set']>[0]) => {
  const app = new AppState()
  app.assetConsent.set(request)
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => <AssetConsentDialog app={app} />, root)
  return { app, root, dispose }
}

afterEach(() => {
  document.body.replaceChildren()
  localStorage.clear()
  setLocale('en')
})

describe('asset modal surfaces', () => {
  it('presents exact consent facts, availability, staged counts, and exact selected digests', () => {
    const retry = vi.fn()
    const blocked = { ...asset, digest: digest('c'), name: 'Private model', sources: [], fetchable: false, detail: 'No provider source.' }
    const mounted = mountConsent({ assets: [{ ...asset, size: 1_572_864, kind: 'model/checkpoint', destination: '/home/user/Dinkster/Models/checkpoints' }, blocked], busy: false, retry })
    const rows = mounted.root.querySelectorAll<HTMLElement>('[data-testid="asset-consent-row"]')
    const choices = mounted.root.querySelectorAll<HTMLButtonElement>('[data-testid="asset-consent-checkbox"]')

    expect(mounted.root.querySelector('[data-testid="asset-consent-dialog"]')?.getAttribute('aria-describedby')).toBe('asset-consent-intro')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.textContent).toContain(digest('a'))
    expect(rows[0]!.textContent).toContain('Download from models.example')
    expect(rows[0]!.querySelector('.asset-decision-source code')?.textContent).toBe('https://models.example/fixture')
    expect(rows[0]!.querySelector('[data-testid="asset-consent-destination"]')?.textContent).toBe('Download folder/home/user/Dinkster/Models/checkpoints')
    expect(rows[1]!.querySelector('[data-testid="asset-consent-destination"]')).toBeNull()
    expect(rows[1]!.dataset['state']).toBe('unresolvable')
    expect(rows[1]!.textContent).toContain(digest('c'))
    expect(choices[0]!.getAttribute('aria-checked')).toBe('true')
    expect(choices[1]!.disabled).toBe(true)
    expect(mounted.root.querySelector('[data-testid="asset-consent-selection-status"]')?.textContent).toBe('1 of 1 available asset selected.')

    choices[0]!.click()
    expect(mounted.root.querySelector('[data-testid="asset-consent-selected-count"]')?.textContent).toBe('0')
    expect(mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-consent-acquire"]')!.disabled).toBe(true)
    choices[0]!.click()
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-consent-acquire"]')!.click()
    expect(retry).toHaveBeenCalledWith([digest('a')])
    mounted.dispose()
  })

  it('offers enable for a disabled folder without selecting a download and blocks it while busy', () => {
    const enableLocation = vi.fn()
    const mounted = mountConsent({ assets: [{ ...asset, fetchable: false, sources: [], disabledLocations: ['studio'] }], busy: false, retry: vi.fn(), enableLocation })
    const enable = () => [...mounted.root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Enable folder: studio')!
    expect(mounted.root.textContent).toContain('Folder not enabled for this project')
    expect(mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-consent-acquire"]')!.disabled).toBe(true)
    enable().click()
    expect(enableLocation).toHaveBeenCalledWith('studio')
    mounted.app.assetConsent.set({ ...mounted.app.assetConsent.get()!, busy: true })
    expect(enable().disabled).toBe(true)
    mounted.dispose()
  })

  it('uses shared modal chrome and blocks incidental dismissal while acquisition is busy', () => {
    const mounted = mountConsent({ assets: [asset], busy: true, retry: vi.fn() })
    const dialog = mounted.root.querySelector<HTMLDialogElement>('[data-testid="asset-consent-dialog"]')!
    const close = mounted.root.querySelector<HTMLButtonElement>('[data-testid="modal-close"]')!

    expect(dialog.open).toBe(true)
    expect(dialog.dataset['modal']).toBe('asset-consent')
    expect(dialog.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(close.disabled).toBe(true)
    const cancel = new Event('cancel', { cancelable: true })
    expect(dialog.dispatchEvent(cancel)).toBe(false)
    expect(mounted.app.assetConsent.get()).toBeDefined()
    expect(mounted.root.querySelector('[data-testid="asset-consent-progress"]')?.textContent).toContain('does not cancel the retry')
    mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-consent-cancel"]')!.click()
    expect(mounted.app.assetConsent.get()).toBeUndefined()
    mounted.dispose()
  })

  it('preserves a submitted subset when the consent request becomes busy', () => {
    const second = { ...asset, digest: digest('b'), name: 'Second model' }
    const mounted = mountConsent({ assets: [asset, second], busy: false, retry: vi.fn() })
    const choices = mounted.root.querySelectorAll<HTMLButtonElement>('[data-testid="asset-consent-checkbox"]')

    choices[1]!.click()
    expect(mounted.root.querySelector('[data-testid="asset-consent-selection-status"]')?.textContent).toBe('1 of 2 available assets selected.')
    const current = mounted.app.assetConsent.get()!
    mounted.app.assetConsent.set({ ...current, busy: true })

    expect(choices[0]!.getAttribute('aria-checked')).toBe('true')
    expect(choices[1]!.getAttribute('aria-checked')).toBe('false')
    expect(choices[0]!.disabled).toBe(true)
    expect(choices[1]!.disabled).toBe(true)
    expect(mounted.root.querySelector('[data-testid="asset-consent-selected-count"]')?.textContent).toBe('1')
    expect(mounted.root.querySelector('[data-testid="asset-consent-selection-status"]')?.textContent).toBe('Acquiring 1 selected asset and retrying the queued request.')
    mounted.dispose()
  })

  it('updates mounted consent chrome while preserving raw facts, selection, focus, and retry identity', () => {
    const retry = vi.fn()
    const assets = [
      { ...asset, name: 'RAW Asset Name', status: 'failed' as const, kind: 'RAW/model-kind', detail: 'RAW backend detail', sources: ['https://raw-host.example/model'] },
      { ...asset, digest: digest('b'), name: 'RAW Packaged Asset', packagedFrom: ['RAW Pack ID'] },
    ]
    const request = { assets, busy: false, retry }
    const mounted = mountConsent(request)
    const dialog = mounted.root.querySelector<HTMLDialogElement>('[data-testid="asset-consent-dialog"]')!
    const rows = [...mounted.root.querySelectorAll<HTMLElement>('[data-testid="asset-consent-row"]')]
    const choices = mounted.root.querySelectorAll<HTMLButtonElement>('[data-testid="asset-consent-checkbox"]')
    choices[1]!.click()
    choices[0]!.focus()

    setLocale('zh')

    expect(dialog.getAttribute('aria-label')).toBe('\u67e5\u770b\u5e76\u83b7\u53d6\u7f3a\u5931\u8d44\u4ea7')
    expect(dialog.textContent).toContain('\u83b7\u53d6\u7f3a\u5931\u8d44\u4ea7')
    expect(dialog.textContent).toContain('\u4ece raw-host.example \u4e0b\u8f7d')
    expect(dialog.textContent).toContain('\u968f\u5305 RAW Pack ID \u63d0\u4f9b')
    expect(mounted.root.querySelector('[data-testid="asset-consent-selection-status"]')?.textContent).toBe('\u5728 2 \u4e2a\u53ef\u7528\u8d44\u4ea7\u4e2d\u5df2\u9009\u62e9 1 \u4e2a\u3002')
    expect([...mounted.root.querySelectorAll('[data-testid="asset-consent-row"]')]).toEqual(rows)
    expect(document.activeElement).toBe(choices[0])
    expect(choices[0]!.getAttribute('aria-checked')).toBe('true')
    expect(choices[1]!.getAttribute('aria-checked')).toBe('false')
    expect(mounted.app.assetConsent.get()).toBe(request)
    for (const raw of ['RAW Asset Name', 'failed', 'RAW/model-kind', 'RAW backend detail', 'RAW Packaged Asset', 'RAW Pack ID', digest('a'), digest('b')]) {
      expect(dialog.textContent).toContain(raw)
    }

    mounted.root.querySelector<HTMLButtonElement>('[data-testid="asset-consent-acquire"]')!.click()
    expect(retry).toHaveBeenCalledWith([digest('a')])
    mounted.dispose()
  })

})
