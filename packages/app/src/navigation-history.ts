/**
 * Back and forward for the editor's areas: the left, right and bottom panels
 * each remember which panels they showed, and the main tab area remembers
 * which tab was active. The arrows act on the focused area: the one last
 * clicked or focused, or the one that last changed because of the user.
 */
import { createSignal, type Signal } from '@dinkster/core'
import {
  activatePanelTab,
  DOCK_ZONE_IDS,
  setZoneOpen,
  zonePlacement,
  zoneTabs,
  type DockLayout,
  type DockZoneId,
  type DockZoneState,
} from './dock-layout.js'
import type { PanelRegistry } from './panels.js'

/** Steps kept per area, oldest dropped first. */
export const HISTORY_LIMIT = 50

export type NavigationArea = DockZoneId | 'tabs'
export type NavigationDirection = -1 | 1

/** One area's steps and the position among them. */
export class NavigationHistory<T> {
  private steps: T[] = []
  private index = -1

  constructor(private readonly same: (a: T, b: T) => boolean) {}

  /** Record a change from ``before`` to ``after``; steps ahead of the position are dropped. */
  record(before: T, after: T): void {
    if (this.same(before, after)) return
    this.steps = this.steps.slice(0, this.index + 1)
    const current = this.steps.at(-1)
    if (current === undefined || !this.same(current, before)) this.steps.push(before)
    this.steps.push(after)
    if (this.steps.length > HISTORY_LIMIT) this.steps = this.steps.slice(-HISTORY_LIMIT)
    this.index = this.steps.length - 1
  }

  /** The nearest step in ``direction`` that ``usable`` accepts. */
  peek(direction: NavigationDirection, usable: (step: T) => boolean): T | undefined {
    return this.find(direction, usable)?.step
  }

  /** Move to the nearest usable step in ``direction`` and return it. */
  go(direction: NavigationDirection, usable: (step: T) => boolean): T | undefined {
    const found = this.find(direction, usable)
    if (found !== undefined) this.index = found.index
    return found?.step
  }

  private find(direction: NavigationDirection, usable: (step: T) => boolean): { step: T; index: number } | undefined {
    for (let index = this.index + direction; index >= 0 && index < this.steps.length; index += direction) {
      const step = this.steps[index]!
      if (usable(step)) return { step, index }
    }
    return undefined
  }
}

/** What a side panel area shows: closed, or each section's visible panel. */
export interface ZoneView {
  readonly open: boolean
  readonly active: readonly (string | undefined)[]
}

export const zoneView = (zone: DockZoneState): ZoneView =>
  zone.open ? { open: true, active: zone.sections.map((section) => section.activeTab) } : { open: false, active: [] }

const sameView = (a: ZoneView, b: ZoneView): boolean =>
  a.open === b.open && a.active.length === b.active.length && a.active.every((id, index) => id === b.active[index])

/** Where an arrow leads: a panel or tab title, or a closed side panel area. */
export type NavigationPlace =
  | { readonly kind: 'title'; readonly title: string }
  | { readonly kind: 'closed'; readonly zone: DockZoneId }

export interface AreaNavigation {
  /** The area the arrows act on. */
  readonly focused: Signal<NavigationArea>
  /** Bumped whenever a step is recorded or taken. */
  readonly changed: Signal<number>
  /** Where the arrow in ``direction`` leads, or undefined when there is nothing to go to. */
  place(direction: NavigationDirection): NavigationPlace | undefined
  /** Take one step in ``direction`` in the focused area; false when there was nothing to go to. */
  go(direction: NavigationDirection): boolean
  dispose(): void
}

export function createAreaNavigation(options: {
  readonly dock: DockLayout
  readonly panels: PanelRegistry
  readonly activeTabId: Signal<string>
  /** The tabs open in this window, with their titles. */
  readonly openTabs: () => readonly { readonly id: string; readonly title: string }[]
}): AreaNavigation {
  const { dock, panels, activeTabId } = options
  const focused = createSignal<NavigationArea>('tabs')
  const changed = createSignal(0)
  const zones = Object.fromEntries(DOCK_ZONE_IDS.map((zone) => [zone, new NavigationHistory<ZoneView>(sameView)])) as Record<DockZoneId, NavigationHistory<ZoneView>>
  const tabs = new NavigationHistory<string>((a, b) => a === b)
  const bump = (): void => changed.update((value) => value + 1)
  let lastTab = activeTabId.get()
  let navigating = false

  const stopDock = dock.onCommit((before, after) => {
    if (navigating) return
    for (const zone of DOCK_ZONE_IDS) {
      const from = zoneView(before.zones[zone])
      const to = zoneView(after.zones[zone])
      if (sameView(from, to)) continue
      zones[zone].record(from, to)
      focused.set(zone)
    }
    bump()
  })
  const stopTabs = activeTabId.subscribe((next) => {
    const previous = lastTab
    lastTab = next
    if (navigating || previous === next) return
    tabs.record(previous, next)
    focused.set('tabs')
    bump()
  })

  const shown = (zone: DockZoneId, id: string): boolean => {
    const panel = panels.get(id)
    return panel !== undefined && panels.placementOf(id) === zonePlacement(zone) && panel.when?.() !== false &&
      zoneTabs(dock.effective().zones[zone]).includes(id)
  }
  const zoneUsable = (zone: DockZoneId) => (view: ZoneView): boolean =>
    !sameView(view, zoneView(dock.effective().zones[zone])) &&
    (!view.open || view.active.every((id) => id === undefined || shown(zone, id)))
  const tabUsable = (id: string): boolean =>
    id !== activeTabId.get() && options.openTabs().some((tab) => tab.id === id)

  const panelTitle = (zone: DockZoneId, view: ZoneView): NavigationPlace => {
    if (!view.open) return { kind: 'closed', zone }
    const current = zoneView(dock.effective().zones[zone])
    // Name the section that changes; with one section that is its panel.
    const id = view.active.find((candidate, index) => candidate !== undefined && candidate !== current.active[index]) ??
      view.active.find((candidate) => candidate !== undefined)
    return { kind: 'title', title: id === undefined ? '' : panels.get(id)?.title ?? id }
  }

  return {
    focused,
    changed,
    place(direction) {
      const area = focused.get()
      if (area === 'tabs') {
        const id = tabs.peek(direction, tabUsable)
        if (id === undefined) return undefined
        return { kind: 'title', title: options.openTabs().find((tab) => tab.id === id)?.title ?? id }
      }
      const view = zones[area].peek(direction, zoneUsable(area))
      return view === undefined ? undefined : panelTitle(area, view)
    },
    go(direction) {
      const area = focused.get()
      navigating = true
      try {
        if (area === 'tabs') {
          const id = tabs.go(direction, tabUsable)
          if (id === undefined) return false
          activeTabId.set(id)
          lastTab = id
        } else {
          const view = zones[area].go(direction, zoneUsable(area))
          if (view === undefined) return false
          let next = dock.effective()
          if (view.open) {
            for (const id of view.active) if (id !== undefined) next = activatePanelTab(next, area, id)
          }
          dock.state.set(setZoneOpen(next, area, view.open))
        }
      } finally {
        navigating = false
        bump()
      }
      return true
    },
    dispose() {
      stopDock()
      stopTabs()
    },
  }
}
