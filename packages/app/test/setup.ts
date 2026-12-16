import { afterEach, beforeEach, expect, vi } from 'vitest'
import { createComponent, type JSX } from 'solid-js'
import { ProductStringsProvider } from '../../ui/src/strings.js'
import { testProductStrings } from '../../ui/test/product-strings.js'
import type { watchSharedClasses } from '../../e2e/shared-classes.js'

// Isolated controls use a complete test catalog, just as hosts supply theirs.
vi.mock('solid-js/web', async (importOriginal) => {
  const actual = await importOriginal<typeof import('solid-js/web')>()
  const withStrings = (view: () => JSX.Element) => createComponent(ProductStringsProvider, {
    strings: testProductStrings,
    get children() { return view() },
  })
  const render: typeof actual.render = (view, ...args) => actual.render(() => withStrings(view), ...args)
  const renderToString = (view: () => JSX.Element, options?: Parameters<typeof actual.renderToString>[1]) => actual.renderToString(() => withStrings(view), options)
  return { ...actual, render, renderToString }
})

export let classes: ReturnType<typeof watchSharedClasses>
if (typeof document !== 'undefined') {
  const { sharedClasses, watchSharedClasses } = await import('../../e2e/shared-classes.js')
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
  // happy-dom has no layout; real-browser tests cover offscreen cards.
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
    }
    unobserve() {}
    disconnect() {}
  })
})

// happy-dom has no top layer; browser tests cover native popover placement.
if (typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover !== 'function') {
  HTMLElement.prototype.showPopover = () => {}
}
if (typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.hidePopover !== 'function') {
  HTMLElement.prototype.hidePopover = () => {}
}

// happy-dom decodes no video; browser tests check presented frames and seeking.
if (typeof HTMLVideoElement !== 'undefined' && typeof HTMLVideoElement.prototype.requestVideoFrameCallback !== 'function') {
  HTMLVideoElement.prototype.requestVideoFrameCallback = () => 0
  HTMLVideoElement.prototype.cancelVideoFrameCallback = () => {}
}

// Unit tests have no real canvas; browser E2E measures the bundled fonts.
vi.mock('../src/canvas-measures.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/canvas-measures.js')>()
  return { canvasMeasures: (...args: Parameters<typeof actual.canvasMeasures>) => ({
    ...actual.canvasMeasures(...args),
    measure: (text: string) => text.length * 6,
  }) }
})
