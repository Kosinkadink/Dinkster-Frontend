import { createSignal } from '@dinkster/core'
import { RequestFailure, supervisorApi } from '@dinkster/client'
import { dataChanged, dataRead, dataRevision } from './data-invalidation.js'
import { desktopBridge, type DinksterDesktopBridge, type DesktopInfo } from './desktop-bridge.js'
import { readSupervisorStatusRecord } from './shell-route.js'
import { availableUpdates, type UpdateReview } from './projects-page/InstallationUpdate.js'
import { setupJobActive } from './setup-job.js'

const CHECK_INTERVAL = 30 * 60_000

/** Desktop discovery and the visible review share one metadata-only plan. */
export function installationUpdateRead(root: string) {
  const read = () => supervisorApi('').setup.planUpdate<UpdateReview>(root)
  return desktopBridge() ? dataRead('', 'installation-update', [root], read, { versioned: true }) : read
}

const discoveries = new WeakMap<DinksterDesktopBridge, ReturnType<typeof createDiscovery>>()

export function desktopInstallationUpdates() {
  const bridge = desktopBridge()
  if (!bridge) return undefined
  let discovery = discoveries.get(bridge)
  if (!discovery) discoveries.set(bridge, discovery = createDiscovery(bridge))
  return discovery
}

function createDiscovery(bridge: DinksterDesktopBridge) {
  const available = createSignal(0)
  let info: DesktopInfo | undefined
  let users = 0
  let primary = false
  let stopInfo: (() => void) | undefined
  let stopRevision: (() => void) | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let pending: Promise<void> | undefined
  let rerun = false
  let homeId: string | undefined
  let generation = 0
  let lifetime = 0
  let lastCheck = 0
  const current = new Map<string, number | null>()
  const results = new Map<string, number>()
  const eligible = (manual = false) => users > 0 && primary && (manual || info?.automaticChecks === true) && navigator.onLine !== false
  const scan = (manual = false) => {
    if (pending || !eligible(manual)) return pending ?? Promise.resolve()
    const attempt = generation
    const active = () => attempt === generation && eligible(manual)
    pending = (async () => {
      try {
        const status = await readSupervisorStatusRecord()
        if (!active() || status.role !== 'home' || typeof status.homeId !== 'string') return
        if (homeId !== status.homeId) {
          if (homeId !== undefined) dataChanged('', ['installation-update', 'installation-facts'], { notify: false })
          homeId = status.homeId
          current.clear()
          results.clear()
          available.set(0)
        }
        const inventory = await supervisorApi('').installations.listInstallations<{
          installations: readonly { root: string }[]
        }>()
        if (!active()) return
        const roots = new Set(inventory.installations.map(row => row.root))
        for (const root of results.keys()) if (!roots.has(root)) results.delete(root)
        for (const root of roots) {
          if (!active()) return
          try {
            const facts = await dataRead('', 'installation-facts', [root], () => supervisorApi('').installations.facts<{
              root: string; current: number | null; host: { kind: string }; build: { source: string } | null
            }>(root))()
            if (!active()) return
            if (facts.root !== root || facts.host.kind !== 'local' || facts.build?.source !== 'published'
              || typeof facts.current !== 'number' || !Number.isSafeInteger(facts.current) || facts.current <= 0) {
              results.delete(root)
              continue
            }
            if (current.has(root) && current.get(root) !== facts.current) {
              dataChanged('', ['installation-update'], { params: [root], notify: false })
            }
            current.set(root, facts.current)
            const review = await installationUpdateRead(root)()
            if (!active()) return
            if (review.plan.root === root && review.plan.stale === false && review.plan.refusal === null && !setupJobActive(review.activeJob)) {
              results.set(root, availableUpdates(review.plan))
            } else results.delete(root)
          } catch (failure) {
            if (failure instanceof RequestFailure && (failure.status === 403 || failure.status === 404)) results.delete(root)
            // Offline or refused reads retain the last confirmed answer.
          }
        }
        if (active()) {
          lastCheck = Date.now()
          available.set([...results.values()].reduce((sum, value) => sum + value, 0))
        }
      } catch {
        // Discovery never blocks opening a project or replaces the last answer.
      }
    })().finally(() => {
      pending = undefined
      if (rerun) {
        rerun = false
        void scan()
      }
    })
    return pending
  }
  const refresh = () => {
    if (!eligible()) return
    dataChanged('', 'installation-facts', 'installation-update')
  }
  const receive = (next: DesktopInfo) => {
    const wasEnabled = info?.automaticChecks === true
    info = next
    if (!next.automaticChecks && wasEnabled) generation++
    if (next.automaticChecks && !wasEnabled) refresh()
  }
  return {
    available,
    check: () => scan(true),
    retain() {
      if (users++ === 0) {
        const attempt = ++lifetime
        generation++
        stopInfo = bridge.onInfo?.(receive)
        stopRevision = dataRevision({ baseUrl: '', usesSharedTransport: true }, 'installation-update').subscribe(() => {
          generation++
          if (pending) rerun = true
          else void scan()
        })
        window.addEventListener('online', refresh)
        timer = setInterval(refresh, CHECK_INTERVAL)
        void Promise.all([bridge.info(), bridge.windowContext?.()]).then(([value, context]) => {
          if (attempt !== lifetime || !users) return
          primary = context === undefined || context.kind === 'primary'
          const wasEnabled = info?.automaticChecks === true
          receive(value as DesktopInfo)
          if (wasEnabled && Date.now() - lastCheck >= CHECK_INTERVAL) refresh()
        }, () => {})
      }
      return () => {
        if (--users !== 0) return
        lifetime++
        generation++
        stopInfo?.()
        stopRevision?.()
        clearInterval(timer)
        window.removeEventListener('online', refresh)
      }
    },
  }
}
