import { onCleanup, onMount } from 'solid-js'

let users = 0

const pointer = () => {
  document.documentElement.dataset['controlFocus'] = 'pointer'
  document.documentElement.dataset['fieldFocus'] = 'pointer'
}
const keyboard = (event: KeyboardEvent) => {
  delete document.documentElement.dataset['controlFocus']
  const target = event.target
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (
    event.key === 'Tab' ||
    !(
      target instanceof Element &&
      target.matches('input, textarea, [contenteditable]')
    )
  )
    delete document.documentElement.dataset['fieldFocus']
}

// A pointer press need not blur a keyboard-focused control. Track modality
// separately from focus, retaining the text fields' Tab-only keyboard rule.
export function useFieldFocus(): void {
  onMount(() => {
    if (users++ === 0) {
      document.addEventListener('pointerdown', pointer, true)
      document.addEventListener('keydown', keyboard, true)
    }
    onCleanup(() => {
      if (--users !== 0) return
      document.removeEventListener('pointerdown', pointer, true)
      document.removeEventListener('keydown', keyboard, true)
      delete document.documentElement.dataset['controlFocus']
      delete document.documentElement.dataset['fieldFocus']
    })
  })
}
