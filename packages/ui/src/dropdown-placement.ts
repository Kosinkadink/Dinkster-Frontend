import { placeFloatingSurface } from '@dinkster/core/floating-surface'

/** Button lists leave their panel's search visible and prefer five visible choices below. */
export function placeButtonDropdown(
  trigger: HTMLElement,
  surface: HTMLElement,
  input: Parameters<typeof placeFloatingSurface>[0],
) {
  const options = surface.querySelectorAll<HTMLElement>('[role^="menuitem"], [role="option"]')
  const last = options[Math.min(5, options.length) - 1]
  let preferredHeight = surface.scrollHeight
  if (last) {
    preferredHeight = last.offsetHeight
    for (let element: HTMLElement | null = last; element && element !== surface; element = element.offsetParent as HTMLElement | null)
      preferredHeight += element.offsetTop
    const style = getComputedStyle(surface)
    preferredHeight += parseFloat(style.paddingBottom) + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)
  }
  const panel = trigger.closest('.dinkster-search, [role="dialog"], [role="region"]')
  const search = panel?.querySelector<HTMLElement>('input[type="search"], .dinkster-search-input')
  const bounds = { ...input.bounds }
  if (search && !surface.contains(search)) {
    const rect = search.getBoundingClientRect()
    if (rect.bottom <= input.anchor.top) bounds.top = Math.max(bounds.top, rect.bottom)
    else if (rect.top >= input.anchor.bottom) bounds.bottom = Math.min(bounds.bottom, rect.top)
  }
  return placeFloatingSurface({ ...input, bounds, preferredHeight: Math.min(input.surface.height, preferredHeight * (surface.currentCSSZoom || 1)) })
}
