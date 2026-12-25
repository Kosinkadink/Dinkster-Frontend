/** The part of an anchor's viewport left visible by its clipping ancestors. */
export function visibleAnchor(element: HTMLElement) {
  if (!element.isConnected || element.getClientRects().length === 0) return undefined
  const rect = element.getBoundingClientRect()
  let top = 0
  let bottom = document.documentElement.clientHeight
  let left = 0
  let right = document.documentElement.clientWidth
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    const style = getComputedStyle(parent)
    const clipsX = /^(auto|scroll|hidden|clip)$/.test(style.overflowX)
    const clipsY = /^(auto|scroll|hidden|clip)$/.test(style.overflowY)
    if (clipsX || clipsY) {
      const bounds = parent.getBoundingClientRect()
      const zoom = parent.currentCSSZoom || 1
      if (clipsX) {
        left = Math.max(left, bounds.left + parent.clientLeft * zoom)
        right = Math.min(right, bounds.left + parent.clientLeft * zoom + parent.clientWidth * zoom)
      }
      if (clipsY) {
        top = Math.max(top, bounds.top + parent.clientTop * zoom)
        bottom = Math.min(bottom, bounds.top + parent.clientTop * zoom + parent.clientHeight * zoom)
      }
    }
    // Top-layer surfaces escape their DOM ancestors' clipping.
    if (parent.matches(':modal, :popover-open')) break
  }
  if (rect.bottom <= top || rect.top >= bottom || rect.right <= left || rect.left >= right ||
      rect.width <= 0 || rect.height <= 0 || top >= bottom || left >= right) return undefined
  return { rect, top, bottom, left, right }
}
