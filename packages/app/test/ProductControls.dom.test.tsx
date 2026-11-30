// @vitest-environment happy-dom

import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProductTextArea as SharedTextArea, ProductTextInput as SharedTextInput } from '@dinkster/ui'
import { ProductCheckbox, ProductRadio, ProductTextArea, ProductTextInput } from '../src/ProductControls.js'
import { NamePrompt } from '../src/NamePrompt.js'

afterEach(() => document.body.replaceChildren())

it('checks spelling only in multiline typing fields, independent of browser defaults', () => {
  const dispose = render(() => <>
    <ProductTextInput aria-label="Name" />
    <ProductTextArea aria-label="Description" />
    <SharedTextInput aria-label="Path" />
    <SharedTextArea aria-label="Note" />
    <SharedTextArea aria-label="One-line row" spellcheck={false} />
    <ProductTextArea aria-label="Technical row" spellcheck={false} />
    <NamePrompt x={0} y={0} testid="name" placeholder="Name" initial="sdxl_base" onCommit={() => undefined} onCancel={() => {}} />
  </>, document.body)
  try {
    for (const field of document.querySelectorAll('input')) expect(field.getAttribute('spellcheck')).toBe('false')
    expect(document.querySelector('[aria-label="Description"]')?.getAttribute('spellcheck')).toBe('true')
    expect(document.querySelector('[aria-label="Note"]')?.getAttribute('spellcheck')).toBe('true')
    expect(document.querySelector('[aria-label="One-line row"]')?.getAttribute('spellcheck')).toBe('false')
    expect(document.querySelector('[aria-label="Technical row"]')?.getAttribute('spellcheck')).toBe('false')
  } finally { dispose() }
})

describe('ProductCheckbox', () => {
  it('exposes controlled boolean and mixed state with one activation callback', () => {
    const [checked, setChecked] = createSignal<false | true | 'mixed'>('mixed')
    const onChange = vi.fn((next: boolean) => setChecked(next))
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ProductCheckbox checked={checked()} ariaLabel="Exposure" onChange={onChange} />, root)
    const control = root.querySelector<HTMLButtonElement>('[role="checkbox"]')!

    expect(control.getAttribute('aria-checked')).toBe('mixed')
    expect(control.getAttribute('aria-label')).toBe('Exposure')
    control.click()
    expect(onChange).toHaveBeenCalledOnce()
    expect(onChange).toHaveBeenCalledWith(true)
    expect(control.getAttribute('aria-checked')).toBe('true')
    control.click()
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(onChange).toHaveBeenLastCalledWith(false)
    expect(control.getAttribute('aria-checked')).toBe('false')
    dispose()
  })

  it('uses a disabled button and preserves wrapping-label activation', () => {
    const onChange = vi.fn()
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <label>Enabled <ProductCheckbox checked={false} disabled onChange={onChange} /></label>, root)
    const control = root.querySelector<HTMLButtonElement>('[role="checkbox"]')!

    expect(control.disabled).toBe(true)
    root.querySelector('label')!.click()
    expect(onChange).not.toHaveBeenCalled()
    dispose()
  })

  it('activates once when a wrapping row label is clicked', () => {
    const onChange = vi.fn()
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <label>Enabled <ProductCheckbox checked={false} onChange={onChange} /></label>, root)

    root.querySelector('label')!.click()
    expect(onChange).toHaveBeenCalledOnce()
    expect(onChange).toHaveBeenCalledWith(true)
    dispose()
  })
})

describe('ProductRadio', () => {
  it('moves and selects with all four arrow keys while skipping disabled options', () => {
    const [selected, setSelected] = createSignal('first')
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => (
      <div role="radiogroup" aria-label="Choice">
        <ProductRadio checked={selected() === 'first'} onSelect={() => setSelected('first')} ariaLabel="First" />
        <ProductRadio checked={false} disabled onSelect={() => setSelected('disabled')} ariaLabel="Disabled" />
        <ProductRadio checked={selected() === 'last'} onSelect={() => setSelected('last')} ariaLabel="Last" />
      </div>
    ), root)
    const radios = root.querySelectorAll<HTMLButtonElement>('[role="radio"]')
    radios[0]!.focus()
    radios[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    expect(selected()).toBe('last')
    expect(document.activeElement).toBe(radios[2])
    expect(radios[2]!.getAttribute('aria-checked')).toBe('true')

    radios[2]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
    expect(selected()).toBe('first')
    expect(document.activeElement).toBe(radios[0])
    radios[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    expect(selected()).toBe('last')
    expect(document.activeElement).toBe(radios[2])
    radios[2]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    expect(selected()).toBe('first')
    expect(document.activeElement).toBe(radios[0])
    dispose()
  })

})
