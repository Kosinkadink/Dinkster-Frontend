import { afterEach, beforeEach, expect, vi } from 'vitest'
import { sharedClasses, watchSharedClasses } from '../../e2e/shared-classes.js'

export let classes: ReturnType<typeof watchSharedClasses>
if (typeof document !== 'undefined') {
  beforeEach(() => {
    classes = watchSharedClasses(sharedClasses)
  })
  afterEach(() => {
    const errors = classes.flush()
    classes.dispose()
    expect(errors).toEqual([])
  })
}

// Unrelated DOM checks use reduced motion; motion checks opt into animated frames.
beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)', addEventListener() {}, removeEventListener() {},
  }))
})

// happy-dom has no top layer; browser tests cover native popover placement.
if (typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover !== 'function') {
  HTMLElement.prototype.showPopover = () => {}
}

// Unit tests have no real canvas; browser E2E measures the bundled fonts.
vi.mock('../src/canvas-measures.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/canvas-measures.js')>()
  return { canvasMeasures: (...args: Parameters<typeof actual.canvasMeasures>) => ({
    ...actual.canvasMeasures(...args),
    measure: (text: string) => text.length * 6,
  }) }
})
