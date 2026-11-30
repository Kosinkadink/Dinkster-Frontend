import { expect, it } from 'vitest'
import { sharedClasses, watchSharedClasses } from '../../e2e/shared-classes.js'

it('rejects indirect undeclared classes even when detached and cleared before checking', () => {
  const doc = document.implementation.createHTMLDocument()
  const monitor = watchSharedClasses(sharedClasses, doc)
  try {
    const valid = doc.createElement('div')
    Reflect.set(valid, 'className', 'tab')
    Reflect.set(valid, 'title', 'unrelated')
    expect(monitor.flush()).toEqual([])

    const el = doc.createElement('div')
    const copy = Object.assign
    copy(el, { className: 'verifier-undeclared' })
    const second = doc.createElement('div')
    Reflect.set(second, 'className', 'verifier-reflect-undeclared')
    const third = doc.createElement('div')
    const { assign } = Object
    assign(third, { className: 'verifier-destructured-undeclared' })
    el.className = ''
    second.className = ''
    third.className = ''
    expect(monitor.flush()).toEqual([
      'Class verifier-undeclared is not in the shared stylesheet',
      'Class verifier-reflect-undeclared is not in the shared stylesheet',
      'Class verifier-destructured-undeclared is not in the shared stylesheet',
    ])
  } finally {
    monitor.dispose()
  }
})
