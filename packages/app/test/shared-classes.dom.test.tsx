import { expect, it } from 'vitest'
import { classes } from './setup.js'

it('rejects indirect undeclared classes even when detached and cleared before checking', () => {
  const doc = document.implementation.createHTMLDocument()
  const valid = doc.createElement('div')
  Reflect.set(valid, 'className', 'tab')
  Reflect.set(valid, 'title', 'unrelated')
  expect(classes.flush()).toEqual([])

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
  const host = doc.createElement('div')
  host.innerHTML = '<template><div></div></template>'
  const templateChild =
    host.querySelector('template')!.content.firstElementChild!
  Reflect.set(templateChild, 'className', 'verifier-template-undeclared')
  templateChild.removeAttribute('class')
  const fragment = doc.createRange().createContextualFragment('<div></div>')
  const fragmentChild = fragment.firstElementChild!
  Reflect.set(fragmentChild, 'className', 'verifier-fragment-undeclared')
  fragmentChild.removeAttribute('class')
  doc.open()
  doc.write(
    '<template><div class="verifier-written-undeclared"></div></template>',
  )
  doc.close()
  doc.querySelector('template')!.innerHTML = ''
  expect(classes.flush()).toEqual([
    'Class verifier-undeclared is not in the shared stylesheet',
    'Class verifier-reflect-undeclared is not in the shared stylesheet',
    'Class verifier-destructured-undeclared is not in the shared stylesheet',
    'Class verifier-template-undeclared is not in the shared stylesheet',
    'Class verifier-fragment-undeclared is not in the shared stylesheet',
    'Class verifier-written-undeclared is not in the shared stylesheet',
  ])
})
