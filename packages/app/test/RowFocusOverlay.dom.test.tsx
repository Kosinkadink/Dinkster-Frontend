import { createSignal, Show } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, expect, it, vi } from 'vitest'
import { setLocale } from '@dinkster/core'
import { RowFocusOverlay, type RowFocusState } from '../src/editors/RowFocusOverlay.js'
import { AppProductStringsProvider } from '../src/product-strings.js'
import chinese from '../src/locales/zh.json'

let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  document.body.replaceChildren()
  setLocale('en')
  vi.unstubAllGlobals()
})

it('renders wired-row facts recorded by an ownerless event, updates their locale and closes on Escape', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  setLocale('en')
  const boundary = document.createElement('section')
  boundary.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)
  const trigger = document.createElement('button')
  document.body.append(trigger, boundary)
  const [focus, setFocus] = createSignal<RowFocusState>()
  const row = {
    tabId: 'tab', graphId: 'graph', nodeId: 'node', valueKey: 'value',
    rect: { x: 100, y: 100, width: 220, height: 24 }, look: 'flat-title' as const,
    nodeTop: 80, nodeBottom: 200,
  }
  const states: readonly RowFocusState[] = [
    { ...row, arriving: { kind: 'wire', state: 'unknown', incoming: [], stored: ['12'] } },
    { ...row, note: { kind: 'color', arriving: '#3366cc80', used: '#3366cc' } },
    { ...row, note: { kind: 'wire', state: 'nothing', incoming: [], stored: ['31'] } },
    { ...row, arriving: { kind: 'wire', state: 'expected', incoming: ['7'], stored: ['20'] } },
  ]
  let next = 0
  trigger.addEventListener('click', () => setFocus(states[next++]!))
  dispose = render(() => <AppProductStringsProvider>
    <Show when={focus()}>{(current) => <RowFocusOverlay focus={current()}
      boundary={boundary} viewport={() => ({ x: 0, y: 0, scale: 1 })}
      onRepresentation={() => {}} onOpen={() => {}} onKeyDown={() => {}}
      onClose={() => setFocus(undefined)} />}</Show>
  </AppProductStringsProvider>, boundary)

  trigger.click()
  await vi.waitFor(() => expect(boundary.textContent).toContain('Not known until it runs'))
  expect(boundary.textContent).toContain('Stored (used when disconnected): 12')
  setLocale('zh')
  expect(boundary.textContent).toContain(chinese['canvas.hover.widget.unknown'])
  expect(boundary.textContent).toContain(chinese['canvas.hover.widget.stored'].replace('{value}', '12'))
  expect(boundary.textContent).not.toContain('Not known until it runs')
  setLocale('en')

  trigger.click()
  expect(boundary.textContent).toContain('The wire brings #3366cc80.')
  expect(boundary.textContent).toContain('This field does not use opacity, so #3366cc is used.')
  trigger.click()
  expect(boundary.textContent).toContain('Nothing: the node this wire comes from was skipped')
  expect(boundary.textContent).toContain('Stored (used when disconnected): 31')
  expect(boundary.textContent).not.toContain('#3366cc80')
  trigger.click()
  expect(boundary.textContent).toContain('From wire: 7')
  expect(boundary.textContent).toContain('Stored (used when disconnected): 20')
  expect(boundary.querySelector('input, textarea')).toBeNull()
  boundary.querySelector('[data-testid="row-focus"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(boundary.querySelector('[data-testid="row-focus"]')).toBeNull()
})
