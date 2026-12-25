import { createSignal as createSolidSignal, onCleanup } from 'solid-js'
import type { AppState } from './app-state.js'
import { canDockInZone, DOCK_ZONE_IDS, MAX_ZONE_SECTIONS, type DockZoneId } from './dock-layout.js'
import { movePanel } from './panel-location.js'
import type { TooltipController } from './tooltips.js'

export const PANEL_DRAG_THRESHOLD = 4
export const DOCK_EDGE_TARGET_SIZE = 24
const GHOST_BAR_SIZE = 6

export interface PanelDragPoint {
  readonly x: number
  readonly y: number
}

export interface PanelDragRect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

export interface PanelDragTabSlot {
  readonly id: string
  readonly rect: PanelDragRect
}

export interface PanelDragTabStripSnapshot {
  readonly rect: PanelDragRect
  readonly slots: readonly PanelDragTabSlot[]
}

export interface PanelDragSectionGeometry {
  /** Index of this rendered section in the zone's DockZoneState.sections. */
  readonly section: number
  readonly bodyRect: PanelDragRect
  readonly tabStrip: PanelDragTabStripSnapshot
  readonly appendRects?: readonly PanelDragRect[]
}

export interface PanelDragVisibleZoneGeometry {
  readonly rect: PanelDragRect
  readonly sections: readonly PanelDragSectionGeometry[]
}

export interface PanelDragSnapshotInput {
  readonly viewportRect: PanelDragRect
  readonly centerRect: PanelDragRect
  readonly canvasRect: PanelDragRect
  readonly zoneSizes: Readonly<Record<DockZoneId, number>>
  /** Tab ids per state section, in section order. */
  readonly zoneOrders: Readonly<Record<DockZoneId, readonly (readonly string[])[]>>
  readonly visibleZones?: Partial<Record<DockZoneId, PanelDragVisibleZoneGeometry>>
}

export interface PanelDragSectionSnapshot {
  readonly section: number
  readonly bodyRect: PanelDragRect
  readonly tabStrip: PanelDragTabStripSnapshot
  readonly appendRects: readonly PanelDragRect[]
}

export interface PanelDragZoneSnapshot {
  readonly zone: DockZoneId
  readonly open: boolean
  readonly edgeRect: PanelDragRect
  readonly ghostRect: PanelDragRect
  readonly previewRect: PanelDragRect
  /** Tab ids per state section, in section order. */
  readonly sectionOrders: readonly (readonly string[])[]
  readonly sections: readonly PanelDragSectionSnapshot[]
  /**
   * Drop area that creates a second section: the far half of a lone
   * section's body (lower half for the side zones, right half for the
   * bottom zone). Undefined when the zone is closed, already sectioned,
   * or has nothing else to leave behind.
   */
  readonly splitRect: PanelDragRect | undefined
}

export interface PanelDragSnapshot {
  readonly viewportRect: PanelDragRect
  readonly canvasRect: PanelDragRect
  readonly zones: Readonly<Record<DockZoneId, PanelDragZoneSnapshot>>
}

export type PanelDragTarget =
  | { readonly kind: 'tab'; readonly zone: DockZoneId; readonly section: number; readonly index: number }
  | { readonly kind: 'zone'; readonly zone: DockZoneId; readonly section: number; readonly index: number }
  | { readonly kind: 'split'; readonly zone: DockZoneId; readonly section: number }
  | { readonly kind: 'edge'; readonly zone: DockZoneId; readonly index: number }
  | { readonly kind: 'floating' }

export interface PanelDragLegality {
  readonly zones: readonly DockZoneId[]
  readonly floating: boolean
}

export interface PanelDragPreview {
  readonly target: PanelDragTarget
  readonly allowed: boolean
}

export interface PanelDragTabFit {
  readonly zone: DockZoneId
  readonly section: number
  readonly slots: readonly PanelDragTabSlot[]
}

export interface PanelDragModel {
  readonly pointerId: number
  readonly panelId: string
  readonly start: PanelDragPoint
  /** Last pointer position accepted by a move; drives the cursor ghost. */
  readonly point: PanelDragPoint
  readonly started: boolean
  readonly rolledBack: boolean
  readonly snapshot: PanelDragSnapshot
  readonly legality: PanelDragLegality
  readonly preview: PanelDragPreview | undefined
  readonly tabFit?: PanelDragTabFit | undefined
}

export type PanelDragPointerDisposition = 'start' | 'owner' | 'foreign'
export type PanelDragReleaseAction = 'click' | 'commit' | 'refuse' | 'rollback'

export interface PanelDragReleaseGeometry {
  readonly snapshot: PanelDragSnapshot
  readonly point: PanelDragPoint
}

export interface PanelDragTargetGeometry {
  readonly rect: PanelDragRect
}

const rectWidth = (rect: PanelDragRect): number => Math.max(0, rect.right - rect.left)
const rectHeight = (rect: PanelDragRect): number => Math.max(0, rect.bottom - rect.top)

const intersectRect = (first: PanelDragRect, second: PanelDragRect): PanelDragRect | undefined => {
  const intersection = {
    left: Math.max(first.left, second.left),
    top: Math.max(first.top, second.top),
    right: Math.min(first.right, second.right),
    bottom: Math.min(first.bottom, second.bottom),
  }
  return rectWidth(intersection) > 0 && rectHeight(intersection) > 0 ? intersection : undefined
}

const zonePreviewRect = (
  center: PanelDragRect,
  zone: DockZoneId,
  requestedSize: number,
): PanelDragRect => {
  const size = zone === 'bottom'
    ? Math.min(Math.max(0, requestedSize), rectHeight(center))
    : Math.min(Math.max(0, requestedSize), rectWidth(center))
  if (zone === 'left') return { ...center, right: center.left + size }
  if (zone === 'right') return { ...center, left: center.right - size }
  return { ...center, top: center.bottom - size }
}

const edgeRect = (viewport: PanelDragRect, zone: DockZoneId): PanelDragRect => {
  if (zone === 'left') {
    return { ...viewport, right: viewport.left + DOCK_EDGE_TARGET_SIZE, bottom: viewport.bottom - DOCK_EDGE_TARGET_SIZE }
  }
  if (zone === 'right') {
    return { ...viewport, left: viewport.right - DOCK_EDGE_TARGET_SIZE, bottom: viewport.bottom - DOCK_EDGE_TARGET_SIZE }
  }
  return { ...viewport, top: viewport.bottom - DOCK_EDGE_TARGET_SIZE }
}

const ghostRect = (preview: PanelDragRect, zone: DockZoneId): PanelDragRect => {
  if (zone === 'left') return { ...preview, right: preview.left + GHOST_BAR_SIZE }
  if (zone === 'right') return { ...preview, left: preview.right - GHOST_BAR_SIZE }
  return { ...preview, top: preview.bottom - GHOST_BAR_SIZE }
}

/** The far half of a lone section's body, where a drop opens a second section. */
const splitRectOf = (zone: DockZoneId, body: PanelDragRect): PanelDragRect =>
  zone === 'bottom'
    ? { ...body, left: (body.left + body.right) / 2 }
    : { ...body, top: (body.top + body.bottom) / 2 }

/** Build the immutable geometry used for every move in one pointer session. */
export function createPanelDragSnapshot(input: PanelDragSnapshotInput): PanelDragSnapshot {
  const zones = {} as Record<DockZoneId, PanelDragZoneSnapshot>
  for (const zone of DOCK_ZONE_IDS) {
    const visible = input.visibleZones?.[zone]
    const fallback = zonePreviewRect(input.centerRect, zone, input.zoneSizes[zone])
    const previewRect = visible?.rect ?? fallback
    const sectionOrders = input.zoneOrders[zone]
    const sections = (visible?.sections ?? []).map((section) => ({
      section: section.section,
      bodyRect: section.bodyRect,
      tabStrip: {
        rect: section.tabStrip.rect,
        slots: section.tabStrip.slots.flatMap((slot) => {
          const rect = intersectRect(slot.rect, section.tabStrip.rect)
          return rect === undefined ? [] : [{ ...slot, rect }]
        }),
      },
      appendRects: section.appendRects ?? [],
    }))
    const lone = sections.length === 1 && sectionOrders.length < MAX_ZONE_SECTIONS
      ? sections[0]
      : undefined
    zones[zone] = {
      zone,
      open: visible !== undefined,
      edgeRect: edgeRect(input.viewportRect, zone),
      ghostRect: ghostRect(fallback, zone),
      previewRect,
      sectionOrders,
      sections,
      splitRect: lone === undefined ? undefined : splitRectOf(zone, lone.bodyRect),
    }
  }
  return { viewportRect: input.viewportRect, canvasRect: input.canvasRect, zones }
}

export function panelDragPointerDisposition(
  ownerPointerId: number | undefined,
  incomingPointerId: number,
): PanelDragPointerDisposition {
  if (ownerPointerId === undefined) return 'start'
  return ownerPointerId === incomingPointerId ? 'owner' : 'foreign'
}

export function beginPanelDragModel(
  pointerId: number,
  panelId: string,
  start: PanelDragPoint,
  snapshot: PanelDragSnapshot,
  legality: PanelDragLegality,
): PanelDragModel {
  return {
    pointerId,
    panelId,
    start,
    point: start,
    started: false,
    rolledBack: false,
    snapshot,
    legality,
    preview: undefined,
  }
}

const contains = (rect: PanelDragRect, point: PanelDragPoint): boolean =>
  point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom

const sectionOrder = (zone: PanelDragZoneSnapshot, section: number): readonly string[] =>
  zone.sectionOrders[section] ?? []

const remainingOrder = (order: readonly string[], panelId: string): readonly string[] =>
  order.filter((id) => id !== panelId)

const tabInsertionIndex = (
  zone: PanelDragZoneSnapshot,
  section: PanelDragSectionSnapshot,
  panelId: string,
  clientX: number,
  fit?: PanelDragTabFit,
): number => {
  const order = remainingOrder(sectionOrder(zone, section.section), panelId)
  const slots = (fit?.slots ?? section.tabStrip.slots)
    .filter((slot) => slot.id !== panelId && order.includes(slot.id))
    .sort((a, b) => a.rect.left - b.rect.left)
  const next = slots.find((slot) => clientX < (slot.rect.left + slot.rect.right) / 2)
  return next === undefined ? order.length : order.indexOf(next.id)
}

export function resolvePanelDragTarget(
  snapshot: PanelDragSnapshot,
  panelId: string,
  point: PanelDragPoint,
  fit?: PanelDragTabFit,
): PanelDragTarget | undefined {
  for (const zoneId of DOCK_ZONE_IDS) {
    const zone = snapshot.zones[zoneId]
    for (const section of zone.sections) {
      if (section.appendRects.some((rect) => contains(rect, point))) {
        return {
          kind: 'zone',
          zone: zoneId,
          section: section.section,
          index: remainingOrder(sectionOrder(zone, section.section), panelId).length,
        }
      }
    }
  }
  for (const zoneId of DOCK_ZONE_IDS) {
    const zone = snapshot.zones[zoneId]
    for (const section of zone.sections) {
      if (contains(section.tabStrip.rect, point)) {
        const tabFit = fit?.zone === zoneId && fit.section === section.section ? fit : undefined
        return {
          kind: 'tab',
          zone: zoneId,
          section: section.section,
          index: tabInsertionIndex(zone, section, panelId, point.x, tabFit),
        }
      }
    }
  }
  for (const zoneId of DOCK_ZONE_IDS) {
    const zone = snapshot.zones[zoneId]
    if (zone.splitRect === undefined || !contains(zone.splitRect, point)) continue
    // Splitting only means something when the zone keeps at least one
    // other tab in its existing section.
    if (zone.sectionOrders.flat().some((id) => id !== panelId)) {
      return { kind: 'split', zone: zoneId, section: zone.sectionOrders.length }
    }
  }
  for (const zoneId of DOCK_ZONE_IDS) {
    const zone = snapshot.zones[zoneId]
    for (const section of zone.sections) {
      if (contains(section.bodyRect, point)) {
        return {
          kind: 'zone',
          zone: zoneId,
          section: section.section,
          index: remainingOrder(sectionOrder(zone, section.section), panelId).length,
        }
      }
    }
  }
  for (const zoneId of DOCK_ZONE_IDS) {
    const zone = snapshot.zones[zoneId]
    if (contains(zone.edgeRect, point)) {
      return { kind: 'edge', zone: zoneId, index: remainingOrder(sectionOrder(zone, 0), panelId).length }
    }
  }
  return contains(snapshot.canvasRect, point) ? { kind: 'floating' } : undefined
}

const targetAllowed = (target: PanelDragTarget, legality: PanelDragLegality): boolean =>
  target.kind === 'floating' ? legality.floating : legality.zones.includes(target.zone)

export function movePanelDragModel(
  model: PanelDragModel,
  pointerId: number,
  point: PanelDragPoint,
): PanelDragModel {
  if (pointerId !== model.pointerId || model.rolledBack) return model
  if (!model.started && Math.hypot(point.x - model.start.x, point.y - model.start.y) < PANEL_DRAG_THRESHOLD) {
    return model
  }
  const target = resolvePanelDragTarget(model.snapshot, model.panelId, point, model.tabFit)
  return {
    ...model,
    point,
    started: true,
    preview: target === undefined ? undefined : { target, allowed: targetAllowed(target, model.legality) },
  }
}

/** Invalidated geometry and interrupted capture both end in the same rollback state. */
export function rollbackPanelDragModel(model: PanelDragModel, pointerId: number): PanelDragModel {
  if (pointerId !== model.pointerId || model.rolledBack) return model
  return { ...model, rolledBack: true, preview: undefined }
}

const sameSemanticTarget = (first: PanelDragTarget, second: PanelDragTarget): boolean => {
  if (first.kind !== second.kind) return false
  if (first.kind === 'floating' || second.kind === 'floating') return true
  if (first.zone !== second.zone) return false
  if (first.kind === 'split' || second.kind === 'split') return true
  if (first.kind === 'edge' || second.kind === 'edge') return first.index === second.index
  return first.section === second.section && first.index === second.index
}

export function panelDragReleaseAction(
  model: PanelDragModel,
  currentGeometry?: PanelDragReleaseGeometry,
): PanelDragReleaseAction {
  if (model.rolledBack) return 'rollback'
  if (!model.started) return 'click'
  if (model.preview === undefined) return 'rollback'
  if (currentGeometry === undefined) return 'rollback'
  const currentTarget = resolvePanelDragTarget(
    currentGeometry.snapshot,
    model.panelId,
    currentGeometry.point,
    model.tabFit,
  )
  if (currentTarget === undefined || !sameSemanticTarget(model.preview.target, currentTarget)) return 'rollback'
  return model.preview.allowed ? 'commit' : 'refuse'
}

export function panelDragTargetGeometry(
  snapshot: PanelDragSnapshot,
  target: PanelDragTarget,
): PanelDragTargetGeometry {
  if (target.kind === 'floating') return { rect: snapshot.canvasRect }
  const zone = snapshot.zones[target.zone]
  if (target.kind === 'edge') return { rect: zone.previewRect }
  if (target.kind === 'split') return { rect: zone.splitRect ?? zone.previewRect }
  const section = zone.sections.find((candidate) => candidate.section === target.section)
  if (section === undefined) return { rect: zone.previewRect }
  return { rect: target.kind === 'zone' ? section.bodyRect : section.tabStrip.rect }
}

/** What the panel drag gesture reads from the shell. */
export interface PanelDragHost {
  readonly app: Pick<AppState, 'panels' | 'dock'>
  readonly tooltips: Pick<TooltipController, 'hide'>
  /** The shell body, read when the gesture runs; it is assigned after creation. */
  readonly bodyElement: () => HTMLElement
  readonly dockWidth: () => number
  readonly railWidth: () => number
  readonly bottomHeight: () => number
  readonly activityBarVisible: () => boolean
}

/**
 * The pointer gesture that drags a docked panel's tab to another place: it
 * measures the dock, follows the pointer, publishes the drag for the overlay
 * and the tab strips, and on release moves the panel, activates it, or rolls
 * back. Create it while the shell component is created; its cleanup joins the
 * component's.
 */
export function createPanelDrag(host: PanelDragHost) {
  const { app, tooltips, bodyElement, dockWidth, railWidth, bottomHeight, activityBarVisible } =
    host
  const [panelDrag, setPanelDrag] = createSolidSignal<PanelDragModel>()
  let panelDragWidth = 0
  let panelDragPointerId: number | undefined
  let disposePanelDrag: (() => void) | undefined
  let updatePanelDragTabFit: ((fit: PanelDragTabFit | undefined) => void) | undefined
  const publishPanelDrag = (drag: PanelDragModel | undefined): void => {
    const active = drag?.started === true && !drag.rolledBack
    if (active) {
      tooltips.hide()
      bodyElement().style.setProperty('--tab-drag-width', `${panelDragWidth}px`)
    } else bodyElement().style.removeProperty('--tab-drag-width')
    setPanelDrag(drag)
    document.body.classList.toggle('panel-drag-active', active)
    document.body.classList.toggle(
      'panel-drag-not-allowed',
      active && drag.preview?.allowed === false,
    )
  }
  const dragRect = (value: DOMRect): PanelDragRect => ({
    left: value.left,
    top: value.top,
    right: value.right,
    bottom: value.bottom,
  })
  const capturePanelDragSnapshot = (): ReturnType<typeof createPanelDragSnapshot> | undefined => {
    const center = bodyElement().querySelector<HTMLElement>(':scope > .canvas-pane')
    const canvas = center?.querySelector<HTMLElement>(':scope > .editor-split-region')
    if (!center || !canvas) return undefined
    const state = app.dock.effective()
    const visibleZones: Partial<Record<DockZoneId, PanelDragVisibleZoneGeometry>> = {}
    for (const host of bodyElement().querySelectorAll<HTMLElement>('.dock-zone[data-zone]')) {
      const zone = DOCK_ZONE_IDS.find((candidate) => candidate === host.dataset['zone'])
      const hostRect = host.getBoundingClientRect()
      if (zone === undefined || hostRect.width === 0 || hostRect.height === 0) continue
      const sections: PanelDragSectionGeometry[] = []
      for (const element of host.querySelectorAll<HTMLElement>(
        '.dock-zone-section[data-section]',
      )) {
        const section = Number.parseInt(element.dataset['section'] ?? '', 10)
        const tabStrip = element.querySelector<HTMLElement>('.product-tablist')
        const body = element.querySelector<HTMLElement>('.product-tabpanel:not([hidden])')
        const overflowButton = element.querySelector<HTMLElement>(
          '[data-panel-title], [data-testid="dock-zone-overflow-button"]',
        )
        if (Number.isNaN(section) || tabStrip === null || body === null) continue
        sections.push({
          section,
          bodyRect: dragRect(body.getBoundingClientRect()),
          tabStrip: {
            rect: dragRect(tabStrip.getBoundingClientRect()),
            slots: [...tabStrip.querySelectorAll<HTMLElement>('.product-tab[data-tab-id]')].map(
              (slot) => ({
                id: slot.dataset['tabId']!,
                rect: dragRect(slot.getBoundingClientRect()),
              }),
            ),
          },
          appendRects:
            overflowButton === null ? [] : [dragRect(overflowButton.getBoundingClientRect())],
        })
      }
      if (sections.length === 0) continue
      visibleZones[zone] = { rect: dragRect(hostRect), sections }
    }
    return createPanelDragSnapshot({
      viewportRect: {
        left: 0,
        top: 0,
        right: window.innerWidth,
        bottom: window.innerHeight,
      },
      centerRect: dragRect(center.getBoundingClientRect()),
      canvasRect: dragRect(canvas.getBoundingClientRect()),
      zoneSizes: {
        left: dockWidth(),
        right: railWidth(),
        bottom: bottomHeight(),
      },
      zoneOrders: {
        left: state.zones.left.sections.map((section) => section.tabs),
        right: state.zones.right.sections.map((section) => section.tabs),
        bottom: state.zones.bottom.sections.map((section) => section.tabs),
      },
      visibleZones,
    })
  }
  const beginPanelDrag = (down: PointerEvent): void => {
    const target =
      down.target instanceof Element
        ? down.target.closest<HTMLElement>(
            '.dock-zone .product-tab[data-tab-id], .dock-zone [data-panel-title][data-tab-id]',
          )
        : null
    if (target === null || down.button !== 0) return
    const pointerId = down.pointerId
    if (panelDragPointerDisposition(panelDragPointerId, pointerId) !== 'start') {
      down.preventDefault()
      down.stopImmediatePropagation()
      return
    }
    const panelId = target.dataset['tabId']
    const zoneElement = target.closest<HTMLElement>('.dock-zone[data-zone]')
    const originZone = DOCK_ZONE_IDS.find((zone) => zone === zoneElement?.dataset['zone'])
    const descriptor = panelId === undefined ? undefined : app.panels.get(panelId)
    const snapshot = capturePanelDragSnapshot()
    if (
      panelId === undefined ||
      originZone === undefined ||
      descriptor === undefined ||
      snapshot === undefined
    )
      return

    disposePanelDrag?.()
    const tab = target.matches('[data-panel-title]')
      ? target
          .closest('.dock-zone-section')!
          .querySelector<HTMLElement>(`.product-tab[data-tab-id="${CSS.escape(panelId)}"]`)!
      : target
    const tablist = tab.closest<HTMLElement>('.product-tablist')!
    const display = tablist.style.display
    const tabDisplay = tab.style.display
    // Title-only headers stretch, but their mounted tab has the landing-row size.
    tablist.style.display = 'flex'
    tab.style.display = 'block'
    panelDragWidth = tab.getBoundingClientRect().width
    tab.style.display = tabDisplay
    tablist.style.display = display
    panelDragPointerId = pointerId
    let drag = beginPanelDragModel(
      pointerId,
      panelId,
      { x: down.clientX, y: down.clientY },
      snapshot,
      {
        zones: DOCK_ZONE_IDS.filter((zone) => canDockInZone(descriptor.allowedPlacements, zone)),
        floating: descriptor.allowedPlacements.includes('floating'),
      },
    )
    updatePanelDragTabFit = (tabFit) => {
      if (panelDrag() === undefined || drag.rolledBack) return
      drag = movePanelDragModel({ ...drag, tabFit }, pointerId, drag.point)
      publishPanelDrag(drag)
    }
    let captured = false
    let disposed = false
    let clickCleanupTimer: ReturnType<typeof setTimeout> | undefined
    const suppressNativeClick = (event: MouseEvent): void => {
      event.preventDefault()
      event.stopImmediatePropagation()
      target.removeEventListener('click', suppressNativeClick, true)
      if (clickCleanupTimer !== undefined) clearTimeout(clickCleanupTimer)
    }
    const releaseClickSuppressionSoon = (): void => {
      clickCleanupTimer = setTimeout(() => {
        target.removeEventListener('click', suppressNativeClick, true)
        clickCleanupTimer = undefined
      }, 0)
    }
    target.addEventListener('click', suppressNativeClick, true)
    down.preventDefault()

    const cleanup = (): void => {
      if (disposed) return
      disposed = true
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', cancelPointer)
      window.removeEventListener('keydown', cancelKey, true)
      window.removeEventListener('scroll', invalidateSnapshot, true)
      window.removeEventListener('resize', invalidateSnapshot)
      target.removeEventListener('lostpointercapture', lostCapture)
      if (captured && target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId)
      if (panelDragPointerId === pointerId) panelDragPointerId = undefined
      updatePanelDragTabFit = undefined
      if (disposePanelDrag === dispose) disposePanelDrag = undefined
    }
    const rollback = (): void => {
      if (disposed || drag.rolledBack) return
      drag = rollbackPanelDragModel(drag, pointerId)
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('keydown', cancelKey, true)
      window.removeEventListener('scroll', invalidateSnapshot, true)
      window.removeEventListener('resize', invalidateSnapshot)
      target.removeEventListener('lostpointercapture', lostCapture)
      if (captured && target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId)
      captured = false
      publishPanelDrag(undefined)
    }
    const dispose = (): void => {
      cleanup()
      publishPanelDrag(undefined)
      target.removeEventListener('click', suppressNativeClick, true)
      if (clickCleanupTimer !== undefined) clearTimeout(clickCleanupTimer)
    }
    const invalidateSnapshot = (event: Event): void => {
      const scroller = event.target
      if (
        event.type === 'scroll' &&
        scroller instanceof Element &&
        bodyElement().contains(scroller)
      ) {
        // A dock tab strip scrolling its own tabs moves no drop box; the strip
        // measures its insertion slots itself and keeps them in step.
        if (scroller.matches('.dock-zone .product-tablist')) return
        const panelBody = scroller.closest('.dock-zone .product-tabpanel')
        // Scrolling panel content cannot move its enclosing drop box. Anything
        // containing the source or measured geometry still invalidates it.
        if (
          panelBody !== null &&
          scroller !== panelBody &&
          !scroller.contains(target) &&
          ![
            ...bodyElement().querySelectorAll(
              '.canvas-pane, .editor-split-region, .dock-zone, .dock-zone-section, .product-tabpanel, .product-tablist, .product-tab, [data-testid="dock-zone-overflow-button"]',
            ),
          ].some((element) => scroller.contains(element))
        )
          return
      }
      rollback()
    }
    const cancelKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      rollback()
    }
    const move = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return
      const wasStarted = drag.started
      drag = movePanelDragModel(drag, pointerId, {
        x: event.clientX,
        y: event.clientY,
      })
      if (!drag.started) return
      if (!wasStarted && !captured) {
        try {
          target.addEventListener('lostpointercapture', lostCapture)
          target.setPointerCapture(pointerId)
          captured = true
        } catch {
          target.removeEventListener('lostpointercapture', lostCapture)
          event.preventDefault()
          event.stopImmediatePropagation()
          rollback()
          cleanup()
          releaseClickSuppressionSoon()
          return
        }
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      publishPanelDrag(drag)
    }
    const finish = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return
      // Restore the unshifted row before the release-time geometry check.
      publishPanelDrag(undefined)
      const currentSnapshot = drag.started ? capturePanelDragSnapshot() : undefined
      const action = panelDragReleaseAction(
        drag,
        currentSnapshot === undefined
          ? undefined
          : {
              snapshot: currentSnapshot,
              point: { x: event.clientX, y: event.clientY },
            },
      )
      const preview = drag.preview
      cleanup()
      publishPanelDrag(undefined)
      if (action === 'click') {
        app.dock.activate(originZone, panelId)
        queueMicrotask(() => target.focus({ preventScroll: true }))
      } else if (action === 'commit' && preview !== undefined) {
        const destinationZone = preview.target.kind === 'floating' ? undefined : preview.target.zone
        // A split drop opens the zone's next section; an edge drop on a
        // closed zone appends to its first section.
        const moved =
          preview.target.kind === 'floating'
            ? movePanel(app.panels, app.dock, panelId, { kind: 'floating' })
            : preview.target.kind === 'split'
              ? movePanel(app.panels, app.dock, panelId, {
                  kind: 'zone',
                  zone: preview.target.zone,
                  section: preview.target.section,
                  index: 0,
                })
              : movePanel(app.panels, app.dock, panelId, {
                  kind: 'zone',
                  zone: preview.target.zone,
                  section: preview.target.kind === 'edge' ? 0 : preview.target.section,
                  index: preview.target.index,
                })
        if (moved && destinationZone !== undefined) {
          queueMicrotask(() => {
            const handle =
              destinationZone === 'left' && activityBarVisible()
                ? '[data-panel-title]'
                : '.product-tab'
            bodyElement()
              .querySelector<HTMLElement>(
                `.dock-zone[data-zone="${destinationZone}"] ${handle}[data-tab-id="${CSS.escape(panelId)}"]`,
              )
              ?.focus({ preventScroll: true })
          })
        }
      }
      releaseClickSuppressionSoon()
    }
    const cancelPointer = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return
      rollback()
      cleanup()
      releaseClickSuppressionSoon()
    }
    const lostCapture = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return
      captured = false
      rollback()
    }
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', cancelPointer)
    window.addEventListener('keydown', cancelKey, true)
    window.addEventListener('scroll', invalidateSnapshot, true)
    window.addEventListener('resize', invalidateSnapshot)
    disposePanelDrag = dispose
  }
  onCleanup(() => {
    disposePanelDrag?.()
    document.body.classList.remove('panel-drag-active', 'panel-drag-not-allowed')
  })
  return {
    panelDrag,
    beginPanelDrag,
    updatePanelDragTabFit: (fit: PanelDragTabFit | undefined): void => updatePanelDragTabFit?.(fit),
  }
}
