import { onCleanup, onMount } from 'solid-js'
import rules from '@dinkster/branding/rules' with { type: 'json' }
import { scheduleMeasurement } from './scroll.js'

function textLines(element: HTMLElement, heading?: HTMLElement | null): { lines: number; words: number; brokenWord: boolean } {
  const centers: number[] = []
  let words = 0
  let brokenWord = false
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  while (walker.nextNode()) {
    if (heading?.contains(walker.currentNode)) continue
    range.selectNodeContents(walker.currentNode)
    for (const rect of range.getClientRects()) {
      if (!rect.width || !rect.height) continue
      const center = rect.top + rect.height / 2
      if (!centers.some((other) => Math.abs(other - center) < rect.height / 2)) centers.push(center)
    }
    for (const word of (walker.currentNode.textContent ?? '').matchAll(/\S+/g)) {
      range.setStart(walker.currentNode, word.index)
      range.setEnd(walker.currentNode, word.index + word[0].length)
      const rects = [...range.getClientRects()].filter((rect) => rect.width && rect.height)
      if (!rects.length) continue
      words++
      const first = rects[0]!
      if (rects.some((rect) => Math.abs(rect.top - first.top) >= first.height / 2)) brokenWord = true
    }
  }
  return { lines: centers.length, words, brokenWord }
}

/** Measures the beside layout at host width, independently of the fitted card's current layout. */
export function createMessageLayout(target: () => HTMLElement, availableWidth?: () => number): void {
  onMount(() => {
    const element = target()
    if (element.closest('[popover]')) return
    let disposed = false
    let pending = false
    let changed = false
    let clone: HTMLElement | undefined
    const schedule = (): void => {
      if (disposed) return
      if (pending) { changed = true; return }
      pending = true
      scheduleMeasurement(prepare)
    }
    const prepare = (): (() => void) => {
      const parent = element.parentElement
      const actions = element.querySelector(':scope > [data-message-actions]')
      if (disposed || !parent || !element.isConnected || !actions) return () => {
        pending = false
        delete element.dataset.messageRow
        delete element.dataset.actionsBelow
        delete element.dataset.messageWrapped
        delete element.dataset.messageOneLine
      }
      const parentStyle = getComputedStyle(parent)
      const style = getComputedStyle(element)
      const width = (availableWidth?.() ?? parent.clientWidth) - parseFloat(parentStyle.paddingLeft) - parseFloat(parentStyle.paddingRight)
        - parseFloat(style.marginLeft) - parseFloat(style.marginRight)
      return () => {
        if (disposed) return
        element.dataset.messageRow = ''
        clone = element.cloneNode(true) as HTMLElement
        clone.dataset.messageMeasuring = ''
        clone.setAttribute('aria-hidden', 'true')
        for (const node of [clone, ...clone.querySelectorAll('[id], [data-testid]')]) {
          node.removeAttribute('id')
          node.removeAttribute('data-testid')
        }
        clone.style.width = `${width}px`
        parent.append(clone)
        scheduleMeasurement(measure)
      }
    }
    const measure = (): (() => void) => {
      if (disposed || !clone) return () => {}
      const copy = clone.querySelector<HTMLElement>(':scope > [data-message-copy]')!
      const actions = clone.querySelector<HTMLElement>(':scope > [data-message-actions]')!
      const heading = copy.querySelector<HTMLElement>('[data-message-heading]')
      const headingText = heading ? textLines(heading) : undefined
      const headingLines = headingText?.lines ?? 0
      const { lines, words, brokenWord } = textLines(copy, heading)
      const oneLine = textLines(copy).lines === 1
      const below = lines > rules.messages.layout.maximumMessageLinesBesideActions
        || headingLines > rules.messages.layout.maximumHeadingLinesBesideActions
        || lines > 1 && words === lines
        || brokenWord || headingText?.brokenWord === true
        || copy.scrollWidth > copy.clientWidth + 1
        || actions.getBoundingClientRect().right > clone.getBoundingClientRect().right
      return () => {
        clone?.remove()
        clone = undefined
        pending = false
        if (disposed) return
        element.dataset.actionsBelow = String(below)
        element.dataset.messageWrapped = String(lines > 1 || headingLines > 1)
        element.dataset.messageOneLine = String(oneLine)
        if (changed) { changed = false; schedule() }
      }
    }
    const resized = new ResizeObserver(schedule)
    resized.observe(element)
    if (element.parentElement) resized.observe(element.parentElement)
    const mutated = new MutationObserver(schedule)
    mutated.observe(element, { childList: true, characterData: true, subtree: true })
    void document.fonts?.ready.then(schedule)
    schedule()
    onCleanup(() => {
      disposed = true
      resized.disconnect()
      mutated.disconnect()
      clone?.remove()
    })
  })
}
