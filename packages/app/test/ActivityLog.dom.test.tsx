// @vitest-environment happy-dom

import { registerCatalog, setLocale } from '@dinkster/core'
import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it } from 'vitest'
import { ActivityLog } from '../src/ActivityLog.js'
import type { AppLogEntry } from '../src/app-state.js'

const entry = (
  index: number,
  severity: AppLogEntry['severity'] = 'info',
): AppLogEntry => ({
  timestamp: Date.UTC(2026, 7, 16, 12, 30, index),
  severity,
  source: index === 2 ? 'Disconnected backend / a-very-long-identifier' : 'Local backend',
  message: index === 2
    ? 'A deliberately long message that remains selectable and wraps instead of clipping.'
    : `Activity message ${index + 1}`,
})

const flush = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
}

afterEach(() => {
  setLocale('en')
  document.body.replaceChildren()
})

describe('ActivityLog', () => {

  it('groups local days, counts filtered severity and clears on one press', async () => {
    const today = new Date()
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 12)
    const [entries, setEntries] = createSignal<readonly AppLogEntry[]>([
      { ...entry(0), timestamp: yesterday.getTime() },
      { ...entry(1, 'warn'), timestamp: today.getTime() },
      { ...entry(2, 'error'), timestamp: today.getTime() },
    ])
    const [dropped, setDropped] = createSignal(212)
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ActivityLog entries={entries} dropped={dropped} onClear={() => {
      setEntries([])
      setDropped(0)
    }} />, root)
    expect([...root.querySelectorAll('.log-day')].map((day) => day.textContent)).toEqual(['Yesterday', 'Today'])
    expect(root.querySelector('.execution-log-truncated')?.textContent).toBe('212 earlier lines were dropped to save memory.')
    const warnings = [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Warnings1')!
    warnings.click()
    await flush()
    expect(root.querySelectorAll('.dinkster-log-row')).toHaveLength(1)
    expect(root.querySelector('.dinkster-log-row')?.textContent).toContain('Activity message 2')
    expect(root.querySelectorAll('.execution-log-truncated')).toHaveLength(1)
    root.querySelector<HTMLButtonElement>('[data-testid="logs-clear"]')!.click()
    await flush()
    expect(root.querySelectorAll('.dinkster-log-row')).toHaveLength(0)
    expect(root.querySelector('.execution-log-truncated')).toBeNull()
    expect(root.querySelector('[data-testid="activity-log-empty"]')).not.toBeNull()
    dispose()
  })

  it('separates exact timestamps, severity, source, and message without color-only meaning', () => {
    const entries = [entry(0), entry(1, 'warn'), entry(2, 'error')]
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ActivityLog entries={() => entries} />, root)

    const log = root.querySelector<HTMLElement>('[role="log"]')!
    const rows = [...root.querySelectorAll<HTMLElement>('.dinkster-log-row')]
    expect(log.getAttribute('aria-label')).toBe('Activity events')
    expect(rows.map((row) => row.querySelector('.dinkster-log-severity')?.textContent)).toEqual([undefined, 'Warning', 'Error'])
    expect(rows[2]!.querySelector('.activity-log-time')?.textContent).toBe(new Date(entries[2]!.timestamp).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }))
    expect(rows[2]!.querySelector('time')?.getAttribute('datetime')).toBe('2026-08-16T12:30:02.000Z')
    expect(rows[2]!.querySelector('.dinkster-log-source')?.textContent).toContain('Disconnected backend')
    expect(rows[2]!.querySelector('.dinkster-log-message')?.textContent).toContain('remains selectable')
    log.focus()
    expect(document.activeElement).toBe(log)
    dispose()
  })

  it('reactively translates mounted chrome without replacing log facts or reader state', async () => {
    registerCatalog('de-DE', {
      'activityLog.aria.contents': '[Aktivitatsinhalt]',
      'activityLog.aria.events': '[Aktivitatsereignisse]',
      'activityLog.empty.description': '[Verbindungs- und Ausfuhrungsereignisse erscheinen hier.]',
      'activityLog.empty.title': '[Noch keine Aktivitat]',
      'error': '[Nicht ubersetzen]',
      'Local backend': '[Nicht ubersetzen]',
    })
    const [entries, setEntries] = createSignal<readonly AppLogEntry[]>([entry(2, 'error')])
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ActivityLog entries={entries} />, root)
    const log = root.querySelector<HTMLDivElement>('[role="log"]')!
    const row = root.querySelector<HTMLElement>('.dinkster-log-row')!
    Object.defineProperty(log, 'clientHeight', { configurable: true, value: 100 })
    Object.defineProperty(log, 'scrollHeight', { configurable: true, value: 200 })
    await flush()
    log.scrollTop = 25
    log.dispatchEvent(new Event('scroll'))
    log.focus()

    setLocale('de-DE')
    await flush()

    expect(root.querySelector('[data-testid="logs-panel"]')?.getAttribute('aria-label')).toBe('[Aktivitatsinhalt]')
    expect(log.getAttribute('aria-label')).toBe('[Aktivitatsereignisse]')
    expect(root.querySelector('[role="log"]')).toBe(log)
    expect(root.querySelector('.dinkster-log-row')).toBe(row)
    expect(document.activeElement).toBe(log)
    expect(log.scrollTop).toBe(25)
    expect(row.querySelector('time')?.getAttribute('datetime')).toBe('2026-08-16T12:30:02.000Z')
    expect(row.querySelector('.dinkster-log-severity')?.textContent).toBe('Error')
    expect(row.querySelector('.dinkster-log-source')?.textContent).toBe('Disconnected backend / a-very-long-identifier')
    expect(row.querySelector('.dinkster-log-message')?.textContent).toContain('remains selectable')

    setEntries([])
    await flush()
    expect(root.querySelector('[data-testid="activity-log-empty"]')?.textContent).toBe('[Noch keine Aktivitat][Verbindungs- und Ausfuhrungsereignisse erscheinen hier.]')
    expect(root.querySelector('[role="log"]')).toBe(log)
    dispose()
  })

  it('follows appended entries only while the reader remains at the tail', async () => {
    const [entries, setEntries] = createSignal<readonly AppLogEntry[]>(Array.from({ length: 6 }, (_, index) => entry(index)))
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ActivityLog entries={entries} />, root)
    const log = root.querySelector<HTMLDivElement>('[role="log"]')!
    Object.defineProperty(log, 'clientHeight', { configurable: true, value: 100 })
    Object.defineProperty(log, 'scrollHeight', { configurable: true, get: () => entries().length * 20 })
    await flush()
    expect(log.scrollTop).toBe(120)

    log.scrollTop = 0
    log.dispatchEvent(new Event('scroll'))
    await flush()
    setEntries((current) => [...current, entry(6)])
    await flush()
    expect(log.scrollTop).toBe(0)

    log.scrollTop = 40
    log.dispatchEvent(new Event('scroll'))
    await flush()
    setEntries((current) => [...current, entry(7)])
    await flush()
    expect(log.scrollTop).toBe(160)

    setEntries([])
    await flush()
    expect(log.scrollTop).toBe(0)
    setEntries([entry(0)])
    await flush()
    expect(root.querySelector<HTMLDivElement>('[role="log"]')).toBe(log)
    dispose()
  })

})
