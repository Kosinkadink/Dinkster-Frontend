import { activeLocale, setLocale, t } from '@dinkster/core'
import { logWarningBadge, problemBadge, PROBLEM_WARNING_BADGE } from '@dinkster/canvas'
import { afterEach, describe, expect, it } from 'vitest'
import { bindLocale, bindPersistedLocale, LOCALE_SETTING_ID, registerLocaleSetting } from '../src/locale.js'
import { SETTINGS_STORAGE_KEY, SettingsRegistry } from '../src/settings.js'
import { resolveTypedNumber } from '../src/widget-commit.js'

function registry(value?: string): SettingsRegistry {
  const stored = value === undefined
    ? null
    : JSON.stringify({ v: 1, values: { [LOCALE_SETTING_ID]: value } })
  const settings = new SettingsRegistry({ getItem: () => stored, setItem: () => undefined })
  registerLocaleSetting(settings)
  return settings
}

afterEach(() => setLocale('en'))

describe('app locale', () => {

  it('punctuates failure sentences and keeps unavailable choices and state names unpunctuated', () => {
    setLocale('en')
    expect(t('storagePanel.unreachable', { count: 1 })).toBe('This folder cannot be reached.')
    expect(t('storagePanel.unreachable', { count: 2 })).toBe('These folders cannot be reached.')
    expect(t('projects.facts.installationsReadFailed')).toBe('Could not read installations.')
    expect(t('projects.facts.unknownInstallation')).toBe('Could not read installations')
    expect(t('choiceList.refreshFailed')).toBe('Refresh failed.')
    expect(t('choiceList.refreshRowError')).toBe('Could not refresh')
    expect(t('installations.state.failed')).toBe('Failed to start')
    expect(t('projects.failed.banner', { project: 'Still life', failed: t('shell.opening.didNotStart', { installation: 'Nightly' }) }))
      .toBe('Still life could not open. Nightly did not start.')
    setLocale('zh')
    expect(t('projects.facts.installationsReadFailed')).toBe('\u65e0\u6cd5\u8bfb\u53d6\u5b89\u88c5\u3002')
    expect(t('projects.facts.unknownInstallation')).toBe('\u65e0\u6cd5\u8bfb\u53d6\u5b89\u88c5')
  })

  it('pluralizes workflow node counts while preserving the selected count in each shipped locale', () => {
    for (const [locale, count, selected, expected] of [
      ['en', 0, 0, '0 nodes, 0 selected'],
      ['en', 1, 0, '1 node, 0 selected'],
      ['en', 1, 1, '1 node, 1 selected'],
      ['en', 5, 2, '5 nodes, 2 selected'],
      ['zh', 0, 0, '0 \u4e2a\u8282\u70b9\uff0c\u5df2\u9009\u62e9 0 \u4e2a'],
      ['zh', 1, 0, '1 \u4e2a\u8282\u70b9\uff0c\u5df2\u9009\u62e9 0 \u4e2a'],
      ['zh', 1, 1, '1 \u4e2a\u8282\u70b9\uff0c\u5df2\u9009\u62e9 1 \u4e2a'],
      ['zh', 5, 2, '5 \u4e2a\u8282\u70b9\uff0c\u5df2\u9009\u62e9 2 \u4e2a'],
    ] as const) {
      setLocale(locale)
      expect(t('shell.status.workflowContext', { count, selected })).toBe(expected)
    }
  })

  it('translates the number side part without changing what Enter keeps or corrects', () => {
    const field = { widgetType: 'INT', options: { min: -7, max: 83, step: 3 } }
    setLocale('zh-CN')
    expect(resolveTypedNumber('not numeric', field, 41)).toEqual({
      kind: 'keep', problem: '\u4e0d\u662f\u6570\u5b57\u3002', result: 'Enter \u4fdd\u7559 41\u3002',
    })
    expect(resolveTypedNumber('100', field, 41)).toEqual({
      kind: 'store', value: 83, problem: '\u9ad8\u4e8e 83\u3002', result: '= 83',
    })
    setLocale('en')
    expect(resolveTypedNumber('not numeric', field, 41)).toEqual({
      kind: 'keep', problem: 'Not a number.', result: 'Enter keeps 41.',
    })
  })

  it('uses desktop locale before browser locale in automatic mode', () => {
    const settings = registry()
    const root = { lang: '', dir: '' }
    const dispose = bindLocale(settings, root, 'en-US', 'zh-CN')
    expect(activeLocale.get().tag).toBe('zh-CN')
    expect(root).toEqual({ lang: 'zh-CN', dir: 'ltr' })
    dispose()
  })

  it('applies an explicit setting and updates the root language', () => {
    const settings = registry('en')
    const root = { lang: '', dir: '' }
    const dispose = bindLocale(settings, root, 'zh-CN')
    expect(activeLocale.get().tag).toBe('en')
    expect(root).toEqual({ lang: 'en', dir: 'ltr' })
    for (const [locale, single, multiple] of [
      ['zh-CN', '\u8b66\u544a', '\u8b66\u544a 3'],
      ['fr-FR', 'Warning', 'Warning 3'],
      ['en', 'Warning', 'Warning 3'],
    ]) {
      setLocale(locale!)
      expect(logWarningBadge(1).glyph).toBe(single)
      expect(logWarningBadge(3).glyph).toBe(multiple)
      expect(problemBadge(PROBLEM_WARNING_BADGE, 1).glyph).toBe(single)
      expect(problemBadge(PROBLEM_WARNING_BADGE, 3).glyph).toBe(multiple)
    }
    dispose()
  })

  it('binds the desktop default and persisted overrides until the setup owner disposes', () => {
    let stored = JSON.stringify({ v: 1, values: { [LOCALE_SETTING_ID]: 'auto' } })
    const storage = { getItem: () => stored, setItem: () => undefined }
    const listeners = new Set<(event: StorageEvent) => void>()
    const events = {
      addEventListener: (_type: 'storage', listener: (event: StorageEvent) => void) => { listeners.add(listener) },
      removeEventListener: (_type: 'storage', listener: (event: StorageEvent) => void) => { listeners.delete(listener) },
    }
    const root = { lang: '', dir: '' }

    const dispose = bindPersistedLocale(storage, root, 'en-US', 'zh-CN', events)
    expect(root).toEqual({ lang: 'zh-CN', dir: 'ltr' })
    expect(listeners.size).toBe(1)

    stored = JSON.stringify({ v: 1, values: { [LOCALE_SETTING_ID]: 'en' } })
    for (const listener of listeners) listener({ key: SETTINGS_STORAGE_KEY } as StorageEvent)
    expect(root).toEqual({ lang: 'en', dir: 'ltr' })

    dispose()
    expect(listeners.size).toBe(0)
  })

})
