// @vitest-environment happy-dom

import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProductSelect, type ProductSelectOption } from '../src/ProductSelect.js'
import { ProductSelect as SharedProductSelect } from '@dinkster/ui'

const key = (target: Element, value: string): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('ProductSelect', () => {
  it('keeps choices through refresh failure and exposes Refresh to keyboard users', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const [state, setState] = createSignal('ready')
    const [value, setValue] = createSignal('red')
    const dispose = render(() => <SharedProductSelect value={value()} onSelect={setValue}
      options={['red', 'green'].map((value) => ({ value, label: value }))}
      refresh={{ label: 'Refresh', pendingLabel: 'Refreshing...', errorLabel: 'Could not refresh',
        pending: state() === 'pending', error: state() === 'error', onRefresh: () => setState('pending') }} />, root)
    try {
      const trigger = root.querySelector<HTMLButtonElement>('[role="combobox"]')!
      trigger.click()
      const refresh = document.querySelector<HTMLButtonElement>('.dinkster-select-refresh button')!
      key(trigger, 'Tab')
      expect(document.activeElement).toBe(refresh)
      refresh.click()
      expect(document.activeElement).toBe(trigger)
      expect(document.querySelector('[role="status"]')?.textContent).toBe('Refreshing...')
      const green = document.querySelector<HTMLElement>('[data-option-id="green"]')!
      green.click()
      expect(value()).toBe('red')
      setState('error')
      expect(document.querySelector('[role="status"]')?.textContent).toBe('Could not refresh')
      expect(green.getAttribute('aria-disabled')).toBe('false')
      green.click()
      expect(value()).toBe('green')
      trigger.click()
      key(trigger, 'Tab')
      key(document.activeElement!, 'Escape')
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(trigger)
    } finally { dispose() }
  })

  it('toggles multiple saved choices in order without closing and retains refused choices', async () => {
    const root = document.createElement('form')
    document.body.append(root)
    const [selected, setSelected] = createSignal(['red', 'blue'])
    let settle!: (accepted: boolean) => void
    const dispose = render(() => <SharedProductSelect name="colors"
      options={['red', 'green', 'blue'].map((value) => ({ value, label: value }))}
      selectedValues={selected()}
      onSelectAsync={async (value, current) => {
        const accepted = await new Promise<boolean>((resolve) => { settle = resolve })
        if (!accepted || !current()) return false
        setSelected((values) => values.includes(value) ? values.filter((item) => item !== value) : [...values, value])
        return true
      }}
    />, root)
    try {
      const trigger = root.querySelector<HTMLButtonElement>('[role="combobox"]')!
      trigger.click()
      const option = (value: string) => document.querySelector<HTMLElement>(`[data-option-id="${value}"]`)!
      option('red').click()
      expect(option('red').getAttribute('aria-selected')).toBe('true')
      settle(true)
      await vi.waitFor(() => expect(trigger.textContent).toBe('blue'))
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      expect(option('red').getAttribute('aria-selected')).toBe('false')
      option('green').click()
      settle(false)
      await vi.waitFor(() => expect(trigger.getAttribute('aria-busy')).toBe('false'))
      expect(trigger.textContent).toBe('blue')
      option('red').click()
      settle(true)
      await vi.waitFor(() => expect(trigger.textContent).toBe('blue, red'))
      expect(new FormData(root).getAll('colors')).toEqual(['blue', 'red'])
      option('green').click()
      key(trigger, 'Escape')
      settle(true)
      await Promise.resolve()
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(trigger.textContent).toBe('blue, red')
    } finally { dispose() }
  })

  it('waits for async acceptance, retains refused selection and isolates dismissed completions', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const [selected, setSelected] = createSignal('alpha')
    const requests: { value: string; current: () => boolean; settle: (accepted: boolean) => void }[] = []
    const dispose = render(() => <ProductSelect
      options={['alpha', 'beta', 'gamma'].map((value) => ({ id: value, label: value, value }))}
      selectedId={selected()}
      onSelectAsync={(option, current) => new Promise<boolean>((settle) => requests.push({ value: option.value, current, settle }))}
    />, root)
    const trigger = root.querySelector<HTMLButtonElement>('[role="combobox"]')!
    key(trigger, 'ArrowDown')
    key(trigger, 'Enter')
    expect(requests[0]!.value).toBe('beta')
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(trigger.getAttribute('aria-busy')).toBe('true')
    expect(trigger.getAttribute('data-selected-id')).toBe('alpha')
    key(trigger, 'End')
    key(trigger, 'Enter')
    expect(requests).toHaveLength(1)
    requests[0]!.settle(false)
    await vi.waitFor(() => expect(trigger.getAttribute('aria-busy')).toBe('false'))
    key(trigger, 'Enter')
    expect(requests[1]!.value).toBe('beta')
    key(trigger, 'Escape')
    expect(requests[1]!.current()).toBe(false)
    key(trigger, 'End')
    key(trigger, 'Enter')
    expect(requests[2]!.value).toBe('gamma')
    requests[1]!.settle(true)
    await Promise.resolve()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(trigger.getAttribute('aria-busy')).toBe('true')
    setSelected('gamma')
    requests[2]!.settle(true)
    await vi.waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('false'))
    expect(trigger.getAttribute('data-selected-id')).toBe('gamma')
    dispose()
    expect(requests[2]!.current()).toBe(false)
  })

  it('exposes combobox state and commits only an explicit keyboard selection', () => {
    const commits = vi.fn()
    const root = document.createElement('div')
    document.body.append(root)
    render(() => <ProductSelect
      ariaLabel="Flavor"
      options={[
        { id: 'alpha', label: 'Alpha', value: 'alpha' },
        { id: 'beta', label: 'Beta', value: 'beta' },
        { id: 'gamma', label: 'Gamma', value: 'gamma' },
      ]}
      selectedId="alpha"
      onSelect={(option) => commits(option.value)}
    />, root)

    const trigger = root.querySelector<HTMLButtonElement>('[role="combobox"]')!
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    key(trigger, 'ArrowDown')
    expect(commits).not.toHaveBeenCalled()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('[role="listbox"]')).not.toBeNull()
    key(trigger, 'End')
    expect(commits).not.toHaveBeenCalled()
    key(trigger, 'Enter')
    expect(commits).toHaveBeenCalledOnce()
    expect(commits).toHaveBeenCalledWith('gamma')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
  })

  it('supports typeahead, disabled options, Home, Space, and Escape without commit', () => {
    const commits = vi.fn()
    const root = document.createElement('div')
    document.body.append(root)
    render(() => <ProductSelect
      ariaLabel="Mount"
      options={[
        { id: 'old', label: 'Old (unavailable)', value: 'old', disabled: true },
        { id: 'output', label: 'Output', value: 'output' },
        { id: 'scratch', label: 'Scratch', value: 'scratch' },
      ]}
      selectedId="old"
      onSelect={(option) => commits(option.value)}
    />, root)

    const trigger = root.querySelector<HTMLButtonElement>('[role="combobox"]')!
    trigger.click()
    expect(document.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('aria-disabled')).toBe('true')
    key(trigger, 's')
    expect(document.getElementById(trigger.getAttribute('aria-activedescendant')!)?.getAttribute('data-option-id')).toBe('scratch')
    key(trigger, 'Escape')
    expect(commits).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(trigger)
    key(trigger, 'Home')
    expect(document.getElementById(trigger.getAttribute('aria-activedescendant')!)?.getAttribute('data-option-id')).toBe('output')
    key(trigger, 'Escape')
    key(trigger, 'ArrowDown')
    expect(document.getElementById(trigger.getAttribute('aria-activedescendant')!)?.getAttribute('data-option-id')).toBe('output')
    key(trigger, ' ')
    expect(commits).toHaveBeenCalledWith('output')
  })

  it('keeps trigger identity and reflects controlled option updates', () => {
    const commits = vi.fn()
    const root = document.createElement('div')
    document.body.append(root)
    const [selected, setSelected] = createSignal('one')
    const [options, setOptions] = createSignal<ProductSelectOption<string>[]>([
      { id: 'one', label: 'One', value: 'one' },
      { id: 'two', label: 'Two', value: 'two' },
    ])
    render(() => <ProductSelect options={options()} selectedId={selected()} onSelect={(option) => { commits(option.value); setSelected(option.id) }} />, root)
    const trigger = root.querySelector<HTMLButtonElement>('[role="combobox"]')!
    trigger.focus()
    trigger.click()
    const gestureTarget = document.querySelector<HTMLElement>('[role="option"][data-option-id="two"]')!
    gestureTarget.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    setOptions([
      { id: 'earlier', label: 'Earlier', value: 'earlier' },
      { id: 'one', label: 'One', value: 'one' },
      { id: 'two', label: 'Two refreshed', value: 'two-refreshed' },
    ])
    expect(gestureTarget.textContent).toBe('Two refreshed')
    gestureTarget.click()
    expect(commits).toHaveBeenCalledWith('two-refreshed')
    expect(trigger.getAttribute('data-selected-id')).toBe('two')
    commits.mockClear()
    setSelected('one')
    trigger.click()
    const disabledTarget = document.querySelector<HTMLElement>('[role="option"][data-option-id="two"]')!
    setOptions([
      { id: 'one', label: 'One', value: 'one' },
      { id: 'two', label: 'Two unavailable', value: 'two-refreshed', disabled: true },
    ])
    expect(disabledTarget.getAttribute('aria-disabled')).toBe('true')
    disabledTarget.click()
    expect(commits).not.toHaveBeenCalled()
    expect(trigger.getAttribute('data-selected-id')).toBe('one')
    key(trigger, 'End')
    setOptions([{ id: 'one', label: 'One', value: 'one' }, { id: 'three', label: 'Three', value: 'three' }])
    expect(root.querySelector('[role="combobox"]')).toBe(trigger)
    expect(document.activeElement).toBe(trigger)
    expect(document.getElementById(trigger.getAttribute('aria-activedescendant')!)?.getAttribute('data-option-id')).toBe('one')
    key(trigger, 'Enter')
    expect(commits).not.toHaveBeenCalled()
  })

  it('contains listbox pointerdown inside a dialog', () => {
    const outside = vi.fn()
    const root = document.createElement('div')
    document.body.append(root)
    render(() => <dialog onPointerDown={outside}>
      <ProductSelect
        options={[{ id: 'one', label: 'One', value: 'one' }, { id: 'two', label: 'Two', value: 'two' }]}
        selectedId="one"
        onSelect={() => undefined}
      />
    </dialog>, root)

    root.querySelector<HTMLButtonElement>('[role="combobox"]')!.click()
    document.querySelector('[role="option"]')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    expect(outside).not.toHaveBeenCalled()
  })

  it('supports an action selector whose committed choice remains unselected', () => {
    const commits = vi.fn()
    const root = document.createElement('div')
    document.body.append(root)
    render(() => <ProductSelect
      ariaLabel="Bind group to surface"
      options={[
        { id: '', label: 'Bind group...', value: '', disabled: true },
        { id: 'group-1', label: 'Group 1', value: 'group-1' },
      ]}
      selectedId=""
      onSelect={(option) => commits(option.value)}
    />, root)

    const trigger = root.querySelector<HTMLButtonElement>('[role="combobox"]')!
    expect(trigger.textContent).toContain('Bind group...')
    for (let invocation = 0; invocation < 2; invocation += 1) {
      trigger.click()
      key(trigger, 'End')
      key(trigger, 'Enter')
      expect(trigger.textContent).toContain('Bind group...')
      expect(document.activeElement).toBe(trigger)
    }
    expect(commits).toHaveBeenCalledTimes(2)
    expect(commits).toHaveBeenNthCalledWith(1, 'group-1')
    expect(commits).toHaveBeenNthCalledWith(2, 'group-1')
  })

  it('restores the exact trigger after a synchronous caller remount', async () => {
    const firstRoot = document.createElement('div')
    const actionRoot = document.createElement('div')
    document.body.append(firstRoot, actionRoot)
    const options = [
      { id: '', label: 'Bind group...', value: '', disabled: true },
      { id: 'group-1', label: 'Group 1', value: 'group-1' },
    ]
    render(() => <ProductSelect
      ariaLabel="Bind group to surface"
      options={options}
      selectedId=""
      onSelect={() => undefined}
    />, firstRoot)
    const mountAction = (): void => {
      render(() => <ProductSelect
        testId={'surface-action-\0'}
        ariaLabel="Bind group to surface"
        options={options}
        selectedId=""
        onSelect={() => {
          actionRoot.replaceChildren()
          mountAction()
        }}
      />, actionRoot)
    }
    mountAction()

    const action = actionRoot.querySelector<HTMLButtonElement>('[role="combobox"]')!
    action.focus()
    action.click()
    key(action, 'End')
    key(action, 'Enter')
    await Promise.resolve()
    expect(action.isConnected).toBe(false)
    expect(document.activeElement).toBe(actionRoot.querySelector('[role="combobox"]'))
    expect(document.activeElement).not.toBe(firstRoot.querySelector('[role="combobox"]'))
  })

})
