// @vitest-environment happy-dom

import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeSettingsError, type RuntimeSettingSection, type RuntimeSettings } from '@dinkster/client'
import { createSignal, registerCatalog, setLocale } from '@dinkster/core'
import { RuntimeSettingsPanel } from '../src/RuntimeSettingsPanel.js'

const section = (value: unknown, overrides: Partial<RuntimeSettingSection> = {}): RuntimeSettingSection => ({
  value,
  source: 'default',
  mutability: 'live',
  writable: true,
  persistence: { available: true, persisted: true },
  ...overrides,
})

const flush = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve() }

function mount(response: RuntimeSettings, update = vi.fn(), clear = vi.fn()) {
  const connection = { api: { runtimeSettings: { settings: vi.fn(async () => response), update, clear } } }
  const root = document.createElement('div')
  document.body.append(root)
  const unmount = render(() => <RuntimeSettingsPanel connection={connection} />, root)
  return { root, connection, unmount }
}

afterEach(() => {
  document.body.replaceChildren()
  setLocale('en')
})

describe('RuntimeSettingsPanel', () => {
  it('retries failures, retains values on failed refresh and rejects old principal reads', async () => {
    const initial: RuntimeSettings = { categories: { granted: ['jobs'], available: ['jobs'] }, settings: { jobs: section({ maxRunningJobs: 3 }) } }
    let resolve!: (value: RuntimeSettings) => void
    let reject!: (cause: unknown) => void
    const connection = {
      principalGeneration: createSignal(0),
      api: { runtimeSettings: {
        settings: vi.fn(() => new Promise<RuntimeSettings>((yes, no) => { resolve = yes; reject = no })),
        update: vi.fn(), clear: vi.fn(),
      } },
    }
    const root = document.createElement('div')
    document.body.append(root)
    vi.useFakeTimers()
    const dispose = render(() => <RuntimeSettingsPanel connection={connection} />, root)
    try {
      reject(new RuntimeSettingsError(503, undefined))
      await flush()
      expect(root.textContent).toContain('Could not load engine settings')
      ;[...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Retry')!.click()
      await vi.advanceTimersByTimeAsync(199)
      expect(root.querySelector('[role="status"]')).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      expect(root.textContent).toContain('Could not load engine settings')
      expect(root.querySelector('button[aria-label="Retry"]')?.getAttribute('aria-busy')).toBe('true')
      const oldResolve = resolve
      connection.principalGeneration.set(1)
      await flush()
      reject(new RuntimeSettingsError(403, undefined))
      await flush()
      oldResolve(initial)
      await flush()
      expect(root.querySelector('[aria-label="Maximum running jobs"]')).toBeNull()
      expect(root.textContent).toContain('You do not have access')
      expect(root.textContent).not.toContain('Retry')
    } finally { dispose(); vi.useRealTimers() }

    const warm = render(() => <RuntimeSettingsPanel connection={connection} />, root)
    resolve(initial)
    await flush()
    warm()
    const retained = render(() => <RuntimeSettingsPanel connection={connection} />, root)
    try {
      const known = root.querySelector<HTMLInputElement>('[aria-label="Maximum running jobs"]')!
      expect(known.value).toBe('3')
      reject(new RuntimeSettingsError(503, undefined))
      await flush()
      expect(root.querySelector('[aria-label="Maximum running jobs"]')).toBe(known)
      expect(root.textContent).toContain('Could not refresh')
      ;[...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Retry')!.click()
      resolve(initial)
      await flush()
      expect(root.textContent).not.toContain('Could not refresh')
      expect(root.querySelector<HTMLInputElement>('[aria-label="Maximum running jobs"]')?.value).toBe('3')
    } finally { retained() }
  })

  it('resets only the changed engine row to its reported default and restores refused resets', async () => {
    const defaults = { diffusion: 'auto', textEncoder: 'auto', vae: 'auto' }
    let stored = { diffusion: 'float16', textEncoder: 'bfloat16', vae: 'auto' }
    let refuse = true
    let release!: () => void
    const pending = new Promise<void>((resolve) => { release = resolve })
    const clear = vi.fn(async (_category: string, field?: string) => {
      await pending
      if (refuse) throw new RuntimeSettingsError(403, { error: 'settings-changes-disabled', category: 'dtype-policy', granted: [] })
      stored = { ...stored, [field!]: defaults[field as keyof typeof defaults] }
      return section(stored, { default: defaults, source: 'runtime' })
    })
    const { root } = mount({ categories: { granted: ['dtype-policy'], available: ['dtype-policy'] }, settings: {
      'dtype-policy': section(stored, { default: defaults, source: 'persisted', mutability: 'on-worker-restart' }),
    } }, undefined, clear)
    await flush()
    const row = (id: string) => root.querySelector<HTMLElement>(`[data-setting-id="dtype-policy.${id}"]`)!
    expect(row('diffusion').dataset.modified).toBe('true')
    expect(row('textEncoder').dataset.modified).toBe('true')
    expect(row('vae').dataset.modified).toBe('false')
    expect(row('vae').querySelector('button')?.textContent).not.toBe('Reset')
    row('diffusion').querySelector<HTMLButtonElement>('button')!.click()
    await flush()
    expect(row('diffusion').textContent).toContain('Auto')
    for (const field of ['diffusion', 'textEncoder', 'vae']) {
      expect(row(field).getAttribute('aria-disabled')).not.toBe('true')
    }
    expect(row('textEncoder').textContent).toContain('BF16')
    release()
    await flush()
    expect(row('diffusion').textContent).toContain('FP16')
    expect(row('diffusion').querySelector('[role="alert"]')).not.toBeNull()
    refuse = false
    row('diffusion').querySelector<HTMLButtonElement>('button')!.click()
    await flush()
    expect(row('diffusion').dataset.modified).toBe('false')
    expect(row('diffusion').textContent).not.toContain('Reset')
    expect(row('diffusion').textContent).toContain('Auto')
    expect(row('textEncoder').textContent).toContain('BF16')
    expect(row('textEncoder').textContent).toContain('Reset')
    expect(stored).toEqual({ diffusion: 'auto', textEncoder: 'bfloat16', vae: 'auto' })
  })

  it('says nothing when no engine settings are available', async () => {
    const { root, unmount } = mount({ categories: { granted: [], available: [] }, settings: {} })
    await flush()
    expect(root.querySelector('[role="note"]')).toBeNull()
    expect(root.textContent).toBe('')
    unmount()
  })

  it('keeps controls usable while saves finish and stores the last choice with sibling edits', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let stored: unknown = { diffusion: 'auto', textEncoder: 'float16', vae: 'float32' }
    const update = vi.fn(async (_category: string, value: unknown) => {
      await held
      stored = value
      return section(value, { source: 'runtime' })
    })
    const { root } = mount({ categories: { granted: ['dtype-policy'], available: ['dtype-policy'] }, settings: {
      'dtype-policy': section(stored),
    } }, update)
    await flush()
    const choose = (label: string, option: string) => {
      const control = root.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
      expect(control.disabled).toBe(false)
      control.click()
      ;[...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((item) => item.textContent === option)!.click()
    }
    choose('Diffusion model precision', 'BF16')
    await flush()
    choose('Text encoder precision', 'FP32')
    choose('Diffusion model precision', 'FP16')
    expect(root.querySelector('[aria-label="Diffusion model precision"]')?.textContent).toContain('FP16')
    release()
    await vi.waitFor(() => expect(stored).toEqual({ diffusion: 'float16', textEncoder: 'float32', vae: 'float32' }))
    expect(root.querySelector('[aria-label="Diffusion model precision"]')?.textContent).toContain('FP16')
    expect(root.querySelector('[aria-label="Text encoder precision"]')?.textContent).toContain('FP32')
  })

  it('saves page controls immediately, preserves sibling values, and restores a refused scalar', async () => {
    const update = vi.fn(async (category: string, value: unknown) => {
      if (category === 'jobs') throw new RuntimeSettingsError(400, { error: 'invalid-settings', category, message: 'Only two jobs are allowed' })
      return section(value, { source: 'runtime', mutability: 'on-worker-restart' })
    })
    const categories = ['dtype-policy', 'jobs', 'fp8-matmul', 'engine-policy', 'logging']
    const { root } = mount({ categories: { granted: categories, available: categories }, settings: {
      'dtype-policy': section({ diffusion: 'auto', textEncoder: 'float16', vae: 'float32' }, { mutability: 'on-worker-restart' }),
      jobs: section({ maxRunningJobs: 2 }),
      'fp8-matmul': section(false, { writable: false, default: true }),
      'engine-policy': section({ preview: 'latent2rgb' }, { writable: false }),
      logging: section({ level: 'info', overrides: {} }, { writable: false }),
    } }, update)
    await flush()
    root.querySelector<HTMLButtonElement>('[aria-label="Diffusion model precision"]')!.click()
    ;[...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((option) => option.textContent === 'BF16')!.click()
    await flush()
    expect(update).toHaveBeenCalledWith('dtype-policy', { diffusion: 'bfloat16', textEncoder: 'float16', vae: 'float32' })
    expect(root.querySelector('[aria-label="Diffusion model precision"]')?.textContent).toContain('BF16')
    const jobs = root.querySelector<HTMLInputElement>('[aria-label="Maximum running jobs"]')!
    jobs.value = '4'; jobs.dispatchEvent(new InputEvent('input', { bubbles: true }))
    jobs.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flush()
    expect(jobs.value).toBe('2')
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Settings could not be saved.')
    expect(root.querySelector('[role="switch"]')).toBeNull()
    const locked = root.querySelector('output')!.closest('section')!
    expect(root.textContent).not.toContain('engine-policy')
    expect(root.textContent).not.toContain('latent2rgb')
    expect(locked.querySelector('[aria-disabled="true"]')).toBeNull()
    expect(locked.querySelectorAll('.dinkster-settings-note')).toHaveLength(1)
    expect(locked.textContent).toContain('This engine does not allow changing these settings from here.')
    expect([...locked.querySelectorAll('output')].map((item) => item.textContent)).toContain('Info')
    expect(locked.querySelector('input, [role="combobox"], [role="switch"]')).toBeNull()
    expect(root.textContent).not.toContain('Reset')
    expect(root.textContent).not.toContain('Unsaved changes')
    expect(root.textContent).toContain('Applies to workers started from now on.')
  })

  it('asks before turning the disk cache off and saves an emptied size as the default', async () => {
    const update = vi.fn(async (_category: string, value: unknown) => section(value, { source: 'runtime' }))
    const categories = ['execution-cache-ram', 'execution-cache-disk']
    const { root } = mount({ categories: { granted: categories, available: categories }, settings: {
      'execution-cache-ram': section({ activeHeadroomBytes: null, inactiveHeadroomBytes: null, capBytes: null }),
      'execution-cache-disk': section({ enabled: true, budgetBytes: 10 * 1024 ** 3 }, { default: { enabled: false, budgetBytes: 10 * 1024 ** 3 } }),
    } }, update)
    await flush()
    const disk = root.querySelector<HTMLButtonElement>('[role="switch"]')!
    const dialogButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find((item) => item.textContent === label)
    for (const turnOff of [() => disk.click(), () => [...root.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === 'Reset')!.click()]) {
      turnOff(); await flush()
      expect(document.querySelector('dialog')?.textContent).toContain('This deletes every result the disk cache saved.')
      dialogButton('Cancel')!.click(); await flush()
      expect(update).not.toHaveBeenCalled()
      expect(disk.getAttribute('aria-checked')).toBe('true')
    }
    disk.click(); await flush()
    dialogButton('Turn off and delete')!.click(); await flush()
    expect(update).toHaveBeenCalledWith('execution-cache-disk', { enabled: false, budgetBytes: 10 * 1024 ** 3 })
    const cap = root.querySelector<HTMLInputElement>('[aria-label="Cached results limit"]')!
    for (const [text, bytes] of [['8M', 8 * 1024 ** 2], ['', null]] as const) {
      cap.value = text; cap.dispatchEvent(new InputEvent('input', { bubbles: true }))
      cap.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await flush()
      expect(update).toHaveBeenLastCalledWith('execution-cache-ram', { activeHeadroomBytes: null, inactiveHeadroomBytes: null, capBytes: bytes })
    }
  })

  it('keeps page list edits until Done succeeds or Cancel discards them', async () => {
    const update = vi.fn().mockRejectedValueOnce(new RuntimeSettingsError(400, { error: 'invalid-settings', category: 'worker-comfy-args', message: 'Argument refused' })).mockImplementation(async (_category: string, value: unknown) => section(value))
    const { root } = mount({ categories: { granted: ['worker-comfy-args'], available: ['worker-comfy-args'] }, settings: {
      'worker-comfy-args': section(['--preview-method', 'auto'], { mutability: 'on-worker-restart' }),
    } }, update)
    await flush()
    const button = (label: string) => Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((item) => item.textContent === label)!
    button('Edit').click()
    let input = root.querySelector<HTMLInputElement>('[aria-label="Worker argument 2"]')!
    input.value = 'latent2rgb'; input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    expect(update).not.toHaveBeenCalled()
    button('Cancel').click()
    button('Edit').click()
    input = root.querySelector<HTMLInputElement>('[aria-label="Worker argument 2"]')!
    expect(input.value).toBe('auto')
    input.value = 'latent2rgb'; input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    button('Done').click(); await flush()
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Settings could not be saved.')
    expect(input.value).toBe('latent2rgb')
    button('Done').click(); await flush()
    expect(update).toHaveBeenLastCalledWith('worker-comfy-args', ['--preview-method', 'latent2rgb'])
    expect(root.querySelector('[aria-label="Worker argument 2"]')).toBeNull()
    button('Edit').click()
    expect(root.querySelector<HTMLInputElement>('[aria-label="Worker argument 2"]')!.value).toBe('latent2rgb')
  })

  it('updates mounted runtime settings from the active locale catalog', async () => {
    registerCatalog('de-DE', {
      'runtimeSettings.jobs.maximumRunning': '[Maximal laufende Auftrage]',
      'runtimeSettings.page.immediateTitle': '{backend} - [Gilt sofort]',
    })
    const { root } = mount({
      categories: { granted: ['jobs'], available: ['jobs'] },
      settings: { jobs: section({ maxRunningJobs: 2 }) },
    })
    await flush()
    expect(root.textContent).toContain('Applies immediately')
    expect(root.textContent).toContain('Maximum running jobs')

    setLocale('de-DE')

    expect(root.textContent).toContain('[Gilt sofort]')
    expect(root.textContent).toContain('[Maximal laufende Auftrage]')
  })
})
