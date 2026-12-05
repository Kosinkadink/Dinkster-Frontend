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

function mount(response: RuntimeSettings, update = vi.fn(), settingsPage = false, clear = vi.fn()) {
  const connection = { fetchRuntimeSettings: vi.fn(async () => response), updateRuntimeSetting: update, clearRuntimeSetting: clear }
  const root = document.createElement('div')
  document.body.append(root)
  const unmount = render(() => <RuntimeSettingsPanel connection={connection} settingsPage={settingsPage} alwaysOpen={settingsPage} />, root)
  return { root, connection, unmount }
}

afterEach(() => {
  document.body.replaceChildren()
  setLocale('en')
})

describe('RuntimeSettingsPanel', () => {

  it('waits for the deciding answer, retries failures, retains drafts on failed refresh and rejects old principal reads', async () => {
    const initial: RuntimeSettings = { categories: { granted: ['jobs'], available: ['jobs'] }, settings: { jobs: section({ maxRunningJobs: 3 }) } }
    let resolve!: (value: RuntimeSettings) => void
    let reject!: (cause: unknown) => void
    const connection = {
      principalGeneration: createSignal(0),
      fetchRuntimeSettings: vi.fn(() => new Promise<RuntimeSettings>((yes, no) => { resolve = yes; reject = no })),
      updateRuntimeSetting: vi.fn(), clearRuntimeSetting: vi.fn(),
    }
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => <RuntimeSettingsPanel connection={connection} alwaysOpen />, root)
    expect(root.querySelector('[role="status"]')).toBeNull()
    expect(root.querySelector('.runtime-settings-toolbar')).toBeNull()
    reject(new RuntimeSettingsError(503, undefined))
    await flush()
    expect(root.textContent).toContain('Could not load settings')
    ;[...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Try again')!.click()
    expect(root.textContent).toContain('Could not load settings')
    expect(root.querySelector('[role="status"]')).toBeNull()
    resolve(initial)
    await flush()
    const input = root.querySelector<HTMLInputElement>('[aria-label="Maximum running jobs"]')!
    input.value = '7'
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    root.querySelector<HTMLButtonElement>('[aria-label="Refresh backend runtime settings"]')!.click()
    reject(new RuntimeSettingsError(503, undefined))
    await flush()
    expect(root.querySelector('[aria-label="Maximum running jobs"]')).toBe(input)
    expect(input.value).toBe('7')
    ;[...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Try again')!.click()
    const oldResolve = resolve
    connection.principalGeneration.set(1)
    await flush()
    expect(root.querySelector('[aria-label="Maximum running jobs"]')).toBeNull()
    reject(new RuntimeSettingsError(403, undefined))
    await flush()
    oldResolve(initial)
    await flush()
    expect(root.querySelector('[aria-label="Maximum running jobs"]')).toBeNull()
    expect(root.textContent).toContain('You do not have access')
    expect(root.textContent).not.toContain('Try again')
    unmount()

    vi.useFakeTimers()
    const dispose = render(() => <RuntimeSettingsPanel connection={connection} alwaysOpen settingsPage />, root)
    try {
      reject(new RuntimeSettingsError(503, undefined))
      await flush()
      expect(root.textContent).toContain('Could not load engine settings')
      ;[...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Try again')!.click()
      await vi.advanceTimersByTimeAsync(199)
      expect(root.querySelector('.dinkster-engine-settings-failure [role="status"]')).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      expect(root.querySelector('.dinkster-engine-settings-failure [role="status"]')?.textContent).toBe('Loading engine settings...')
      resolve(initial)
      await vi.advanceTimersByTimeAsync(299)
      expect(root.querySelector('[aria-label="Maximum running jobs"]')).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      expect(root.querySelector<HTMLInputElement>('[aria-label="Maximum running jobs"]')?.value).toBe('3')
    } finally { dispose(); vi.useRealTimers() }

    const warm = render(() => <RuntimeSettingsPanel connection={connection} alwaysOpen settingsPage />, root)
    resolve(initial)
    await flush()
    warm()
    const retained = render(() => <RuntimeSettingsPanel connection={connection} alwaysOpen settingsPage />, root)
    try {
      const known = root.querySelector<HTMLInputElement>('[aria-label="Maximum running jobs"]')!
      expect(known.value).toBe('3')
      reject(new RuntimeSettingsError(503, undefined))
      await flush()
      expect(root.querySelector('[aria-label="Maximum running jobs"]')).toBe(known)
      expect(root.textContent).toContain('Could not refresh')
      expect(root.querySelector('.dinkster-engine-settings-failure')).toBeNull()
      ;[...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Try again')!.click()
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
    } }, undefined, true, clear)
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

  it.each([false, true])('says nothing when no engine settings are available (settings page: %s)', async (settingsPage) => {
    const { root, unmount } = mount({ categories: { granted: [], available: [] }, settings: {} }, undefined, settingsPage)
    if (!settingsPage) root.querySelector<HTMLButtonElement>('.runtime-settings-toggle')!.click()
    await flush()
    expect(root.querySelector('[role="note"]')).toBeNull()
    expect(root.textContent).not.toContain('This backend did not report any runtime setting categories.')
    if (settingsPage) expect(root.textContent).toBe('')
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
    } }, update, true)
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
    } }, update, true)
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
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Only two jobs are allowed')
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

  it('keeps page list edits until Done succeeds or Cancel discards them', async () => {
    const update = vi.fn().mockRejectedValueOnce(new RuntimeSettingsError(400, { error: 'invalid-settings', category: 'worker-comfy-args', message: 'Argument refused' })).mockImplementation(async (_category: string, value: unknown) => section(value))
    const { root } = mount({ categories: { granted: ['worker-comfy-args'], available: ['worker-comfy-args'] }, settings: {
      'worker-comfy-args': section(['--preview-method', 'auto'], { mutability: 'on-worker-restart' }),
    } }, update, true)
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
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Argument refused')
    expect(input.value).toBe('latent2rgb')
    button('Done').click(); await flush()
    expect(update).toHaveBeenLastCalledWith('worker-comfy-args', ['--preview-method', 'latent2rgb'])
    expect(root.querySelector('[aria-label="Worker argument 2"]')).toBeNull()
    button('Edit').click()
    expect(root.querySelector<HTMLInputElement>('[aria-label="Worker argument 2"]')!.value).toBe('latent2rgb')
  })

  it('updates mounted runtime settings from the active locale catalog', async () => {
    registerCatalog('de-DE', {
      'runtimeSettings.category.jobs': '[Auftragsparallelitat]',
      'runtimeSettings.editor.legend': '[Bearbeite {category}]',
      'runtimeSettings.jobs.maximumRunning': '[Maximal laufende Auftrage]',
      'runtimeSettings.panel.description': '[Wirksame Werte und Berechtigungen]',
      'runtimeSettings.panel.title': '[Laufzeiteinstellungen]',
    })
    const { root } = mount({
      categories: { granted: ['jobs'], available: ['jobs'] },
      settings: { jobs: section({ maxRunningJobs: 2 }) },
    })
    root.querySelector<HTMLButtonElement>('.runtime-settings-toggle')!.click()
    await flush()
    expect(root.textContent).toContain('Runtime settings')
    expect(root.textContent).toContain('Maximum running jobs')

    setLocale('de-DE')

    expect(root.textContent).toContain('[Laufzeiteinstellungen]')
    expect(root.textContent).toContain('[Maximal laufende Auftrage]')
    expect(root.querySelector('legend')?.textContent).toBe('[Bearbeite [Auftragsparallelitat]]')
  })

  it('fetches only when expanded, refreshes manually, and renders dynamic metadata plus unknown categories', async () => {
    const { root, connection } = mount({
      categories: { granted: [], available: ['memory-headroom', 'comfy-args'] },
      settings: {
        'memory-headroom': section('256M', { mutability: 'on-worker-restart' }),
        'comfy-args': section({ preview: 'latent2rgb' }),
      },
    })
    expect(connection.fetchRuntimeSettings).not.toHaveBeenCalled()
    root.querySelector<HTMLButtonElement>('.runtime-settings-toggle')!.click()
    await flush()
    expect(connection.fetchRuntimeSettings).toHaveBeenCalledTimes(1)
    expect(root.querySelector('[data-category="comfy-args"] code')?.textContent).toBe('{"preview":"latent2rgb"}')
    expect(root.textContent).toContain('Changes apply to workers started later.')
    expect(root.querySelector('.runtime-settings-editor')).toBeNull()
    root.querySelector<HTMLButtonElement>('[aria-label="Refresh backend runtime settings"]')!.click()
    await flush()
    expect(connection.fetchRuntimeSettings).toHaveBeenCalledTimes(2)
  })

  it('refuses an older refresh result after a setting update starts', async () => {
    const initial = { categories: { granted: ['jobs'], available: ['jobs'] }, settings: { jobs: section({ maxRunningJobs: 2 }) } }
    let resolveRefresh!: (value: RuntimeSettings) => void
    const connection = {
      fetchRuntimeSettings: vi.fn()
        .mockResolvedValueOnce(initial)
        .mockImplementationOnce(() => new Promise<RuntimeSettings>((resolve) => { resolveRefresh = resolve })),
      updateRuntimeSetting: vi.fn(async () => section({ maxRunningJobs: 4 }, { source: 'runtime' })),
      clearRuntimeSetting: vi.fn(),
    }
    const root = document.createElement('div')
    document.body.append(root)
    render(() => <RuntimeSettingsPanel connection={connection} />, root)
    root.querySelector<HTMLButtonElement>('.runtime-settings-toggle')!.click()
    await flush()
    root.querySelector<HTMLButtonElement>('[aria-label="Refresh backend runtime settings"]')!.click()
    const input = root.querySelector<HTMLInputElement>('[aria-label="Maximum running jobs"]')!
    input.value = '4'
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    root.querySelector<HTMLFormElement>('form[data-category="jobs"]')!.requestSubmit()
    await flush()
    expect(root.querySelector('[data-category="jobs"] code')?.textContent).toBe('{"maxRunningJobs":4}')

    resolveRefresh(initial)
    await flush()

    expect(root.querySelector('[data-category="jobs"] code')?.textContent).toBe('{"maxRunningJobs":4}')
  })

  it('renders editors only for categories that are both granted and writable', async () => {
    const { root } = mount({
      categories: { granted: ['jobs', 'logging'], available: ['jobs', 'logging', 'aimdo-policy'] },
      settings: {
        jobs: section({ maxRunningJobs: 2 }),
        logging: section({ level: 'info', overrides: { 'dinkster.pack': 'debug' } }, { writable: false }),
        'aimdo-policy': section('auto'),
      },
    })
    root.querySelector<HTMLButtonElement>('.runtime-settings-toggle')!.click()
    await flush()
    expect(root.querySelectorAll('.runtime-settings-editor')).toHaveLength(1)
    expect(root.querySelector('.runtime-settings-editor')?.getAttribute('data-category')).toBe('jobs')
  })

  it('edits component dtypes independently and exposes the FP8 control', async () => {
    const update = vi.fn(async (_category: string, value: unknown) => section(value, { source: 'runtime' }))
    const categories = ['dtype-policy', 'fp8-matmul']
    const { root } = mount({
      categories: { granted: categories, available: categories },
      settings: {
        'dtype-policy': section({ diffusion: 'auto', textEncoder: 'float16', vae: 'float32' }, { mutability: 'on-worker-restart' }),
        'fp8-matmul': section(false, { mutability: 'on-worker-restart' }),
      },
    }, update)
    root.querySelector<HTMLButtonElement>('.runtime-settings-toggle')!.click(); await flush()

    root.querySelector<HTMLButtonElement>('[aria-label="Diffusion model dtype"]')!.click()
    document.querySelector<HTMLElement>('[role="option"][data-option-id="bfloat16"]')!.click()
    root.querySelector<HTMLFormElement>('form[data-category="dtype-policy"]')!.requestSubmit(); await flush()

    const fp8 = root.querySelector<HTMLInputElement>('[aria-label="Native FP8 matrix multiplication"]')!
    fp8.click()
    root.querySelector<HTMLFormElement>('form[data-category="fp8-matmul"]')!.requestSubmit(); await flush()

    expect(update.mock.calls).toEqual([
      ['dtype-policy', { diffusion: 'bfloat16', textEncoder: 'float16', vae: 'float32' }],
      ['fp8-matmul', true],
    ])
  })

  it('submits the typed jobs body, replaces the returned section, and reports in-memory persistence', async () => {
    const updated = section({ maxRunningJobs: 4 }, { source: 'runtime', persistence: { available: false, persisted: false } })
    const update = vi.fn(async () => updated)
    const { root } = mount({ categories: { granted: ['jobs'], available: ['jobs'] }, settings: { jobs: section({ maxRunningJobs: 2 }) } }, update)
    root.querySelector<HTMLButtonElement>('.runtime-settings-toggle')!.click(); await flush()
    const input = root.querySelector<HTMLInputElement>('[aria-label="Maximum running jobs"]')!
    input.value = '4'; input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    root.querySelector<HTMLFormElement>('form')!.requestSubmit(); await flush()
    expect(update).toHaveBeenCalledWith('jobs', { maxRunningJobs: 4 })
    expect(root.querySelector('[data-category="jobs"] code')?.textContent).toBe('{"maxRunningJobs":4}')
    expect(root.textContent).toContain('This change is in-memory only')
  })

  it('submits every category shape and keeps map-row focus through multi-character edits', async () => {
    const update = vi.fn(async (_category: string, value: unknown) => section(value, { source: 'runtime' }))
    const categories = ['memory-budgets', 'memory-headroom', 'aimdo-policy', 'logging']
    const { root } = mount({ categories: { granted: categories, available: categories }, settings: {
      'memory-budgets': section({ ram: '8G' }),
      'memory-headroom': section('256M', { mutability: 'live' }),
      'aimdo-policy': section('auto'),
      logging: section({ level: 'info', overrides: { 'dinkster.old': 'debug' } }),
    } }, update)
    root.querySelector<HTMLButtonElement>('.runtime-settings-toggle')!.click(); await flush()

    const budget = root.querySelector<HTMLInputElement>('[aria-label="ram memory budget"]')!
    budget.focus()
    for (const value of ['2', '24', '24G']) { budget.value = value; budget.dispatchEvent(new InputEvent('input', { bubbles: true })); expect(document.activeElement).toBe(budget) }
    root.querySelector<HTMLFormElement>('form[data-category="memory-budgets"]')!.requestSubmit(); await flush()

    const headroom = root.querySelector<HTMLInputElement>('[aria-label="Memory headroom"]')!
    headroom.value = '512M'; headroom.dispatchEvent(new InputEvent('input', { bubbles: true }))
    root.querySelector<HTMLFormElement>('form[data-category="memory-headroom"]')!.requestSubmit(); await flush()

    const policy = root.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Aimdo policy"]')!
    const callsBeforePolicy = update.mock.calls.length
    policy.click()
    document.querySelector<HTMLElement>('[role="option"][data-option-id="off"]')!.click()
    expect(update).toHaveBeenCalledTimes(callsBeforePolicy)
    root.querySelector<HTMLFormElement>('form[data-category="aimdo-policy"]')!.requestSubmit(); await flush()

    const logger = root.querySelector<HTMLInputElement>('[aria-label="Logger name"]')!
    logger.focus()
    for (const value of ['d', 'dinkster', 'dinkster.new']) { logger.value = value; logger.dispatchEvent(new InputEvent('input', { bubbles: true })); expect(document.activeElement).toBe(logger) }
    const loggerLevel = root.querySelector<HTMLInputElement>('[aria-label="dinkster.new log level"]')!
    loggerLevel.value = 'warning'; loggerLevel.dispatchEvent(new InputEvent('input', { bubbles: true }))
    root.querySelector<HTMLFormElement>('form[data-category="logging"]')!.requestSubmit(); await flush()

    expect(update.mock.calls.map(([category, body]) => [category, body])).toEqual([
      ['memory-budgets', { ram: '24G' }],
      ['memory-headroom', '512M'],
      ['aimdo-policy', 'off'],
      ['logging', { level: 'info', overrides: { 'dinkster.new': 'warning' } }],
    ])
  })

  it('keeps an unknown logging level draft representable in the product listbox', async () => {
    const update = vi.fn(async (_category: string, value: unknown) => section(value))
    const { root } = mount({ categories: { granted: ['logging'], available: ['logging'] }, settings: {
      logging: section({ level: 'trace', overrides: {} }),
    } }, update)
    root.querySelector<HTMLButtonElement>('.runtime-settings-toggle')!.click(); await flush()
    const trigger = root.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Default log level"]')!
    expect(trigger.textContent).toContain('trace')
    trigger.click()
    expect(document.querySelector('[role="option"][data-option-id="trace"]')?.getAttribute('aria-selected')).toBe('true')
    document.querySelector<HTMLElement>('[role="option"][data-option-id="warning"]')!.click()
    expect(update).not.toHaveBeenCalled()
    root.querySelector<HTMLFormElement>('form[data-category="logging"]')!.requestSubmit(); await flush()
    expect(update).toHaveBeenCalledWith('logging', { level: 'warning', overrides: {} })
  })

  it('edits worker args in row order, drops empty rows, preserves verbatim values and replaces only its section', async () => {
    const updated = section(['--server-value'], { source: 'runtime', mutability: 'on-worker-restart' })
    const update = vi.fn(async () => updated)
    const { root } = mount({
      categories: { granted: ['worker-comfy-args'], available: ['worker-comfy-args', 'jobs'] },
      settings: {
        'worker-comfy-args': section(['--preview-size', '321', '--remove-me'], { mutability: 'on-worker-restart' }),
        jobs: section({ maxRunningJobs: 2 }),
      },
    }, update)
    root.querySelector<HTMLButtonElement>('.runtime-settings-toggle')!.click(); await flush()

    const second = root.querySelector<HTMLInputElement>('[aria-label="Worker argument 2"]')!
    second.focus()
    for (const value of [' ', '  spaced', '  spaced value  ']) {
      second.value = value
      second.dispatchEvent(new InputEvent('input', { bubbles: true }))
      expect(document.activeElement).toBe(second)
    }
    root.querySelector<HTMLButtonElement>('[aria-label="Remove worker argument 3"]')!.click()
    const add = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === 'Add argument')!
    add.click()
    let inputs = root.querySelectorAll<HTMLInputElement>('form[data-category="worker-comfy-args"] input')
    inputs[2]!.value = '   '; inputs[2]!.dispatchEvent(new InputEvent('input', { bubbles: true }))
    add.click()
    inputs = root.querySelectorAll<HTMLInputElement>('form[data-category="worker-comfy-args"] input')
    inputs[3]!.value = '--flag=value'; inputs[3]!.dispatchEvent(new InputEvent('input', { bubbles: true }))
    root.querySelector<HTMLFormElement>('form[data-category="worker-comfy-args"]')!.requestSubmit(); await flush()

    expect(update).toHaveBeenCalledWith('worker-comfy-args', ['--preview-size', '  spaced value  ', '--flag=value'])
    expect(root.querySelector('[data-category="worker-comfy-args"] code')?.textContent).toBe('["--server-value"]')
    expect(root.querySelector('[data-category="jobs"] code')?.textContent).toBe('{"maxRunningJobs":2}')
  })

  it('submits an empty worker args array when every row is empty', async () => {
    const update = vi.fn(async (_category: string, value: unknown) => section(value))
    const { root } = mount({ categories: { granted: ['worker-comfy-args'], available: ['worker-comfy-args'] }, settings: { 'worker-comfy-args': section(['', '   ']) } }, update)
    root.querySelector<HTMLButtonElement>('.runtime-settings-toggle')!.click(); await flush()
    root.querySelector<HTMLFormElement>('form[data-category="worker-comfy-args"]')!.requestSubmit(); await flush()
    expect(update).toHaveBeenCalledWith('worker-comfy-args', [])
  })

  it('keeps structured validation and permission failures inline until the next edit', async () => {
    const update = vi.fn()
      .mockRejectedValueOnce(new RuntimeSettingsError(400, { error: 'invalid-settings', category: 'jobs', message: 'must be at least 1' }))
      .mockRejectedValueOnce(new RuntimeSettingsError(403, { error: 'settings-changes-disabled', category: 'jobs', granted: ['logging'] }))
    const { root } = mount({ categories: { granted: ['jobs'], available: ['jobs'] }, settings: { jobs: section({ maxRunningJobs: 2 }) } }, update)
    root.querySelector<HTMLButtonElement>('.runtime-settings-toggle')!.click(); await flush()
    const form = root.querySelector<HTMLFormElement>('form')!
    const input = root.querySelector<HTMLInputElement>('[aria-label="Maximum running jobs"]')!
    input.value = '3'; input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    form.requestSubmit(); await flush()
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Settings could not be saved. must be at least 1')
    input.value = '4'; input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    expect(root.querySelector('[role="alert"]')).toBeNull()
    form.requestSubmit(); await flush()
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Settings could not be saved. You do not have access.')
  })

  it('renders worker deny-list details only when complete and clears them on edit or success', async () => {
    const update = vi.fn()
      .mockRejectedValueOnce(new RuntimeSettingsError(400, { error: 'invalid-settings', category: 'worker-comfy-args', message: 'flag only', offendingFlag: '--port' }))
      .mockRejectedValueOnce(new RuntimeSettingsError(400, { error: 'invalid-settings', category: 'worker-comfy-args', message: 'owner only', owner: 'Dinkster server' }))
      .mockRejectedValueOnce(new RuntimeSettingsError(400, { error: 'invalid-settings', category: 'worker-comfy-args', message: 'Dinkster owns --port', offendingFlag: '--port', owner: 'Dinkster server' }))
      .mockResolvedValueOnce(section(['--preview-size'], { source: 'runtime' }))
    const { root } = mount({ categories: { granted: ['worker-comfy-args'], available: ['worker-comfy-args'] }, settings: { 'worker-comfy-args': section(['--port']) } }, update)
    root.querySelector<HTMLButtonElement>('.runtime-settings-toggle')!.click(); await flush()
    const form = root.querySelector<HTMLFormElement>('form')!
    const input = root.querySelector<HTMLInputElement>('[aria-label="Worker argument 1"]')!

    input.value = '--preview-size'; input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    form.requestSubmit(); await flush()
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Settings could not be saved. flag only')
    input.value = '--owner-check'; input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    expect(root.querySelector('[role="alert"]')).toBeNull()

    form.requestSubmit(); await flush()
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Settings could not be saved. owner only')
    input.value = '--deny-check'; input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    expect(root.querySelector('[role="alert"]')).toBeNull()

    form.requestSubmit(); await flush()
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Settings could not be saved. Dinkster owns --portRejected flag: --port (owned by Dinkster server).')
    input.value = '--server-value'; input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    form.requestSubmit(); await flush()
    expect(root.querySelector('[role="alert"]')).toBeNull()
    expect(root.querySelector('[data-category="worker-comfy-args"] code')?.textContent).toBe('["--preview-size"]')
  })
})
