/** Bind directly with on:wheel so cancellation also works over tab buttons. */
export function scrollTabRow(event: WheelEvent & { readonly currentTarget: HTMLElement }): void {
  const row = event.currentTarget
  if (row.scrollWidth <= row.clientWidth) return
  // Own the gesture even at an end, rather than scrolling a parent surface.
  event.preventDefault()
  event.stopPropagation()
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE
    ? Number.parseFloat(getComputedStyle(row).lineHeight) || row.clientHeight
    : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? row.clientWidth : 1
  row.scrollLeft += delta * unit
}
