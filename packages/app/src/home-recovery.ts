import { createSignal, onCleanup, type Accessor } from 'solid-js'
import { readHomeStatus, type HomeStatus, type ProjectInstallation } from './shell-route.js'

export interface HomeRecovery {
  readonly state: Accessor<'ready' | 'restarting' | 'failed'>
  readonly revision: Accessor<number>
  readonly bannerDismissed: Accessor<boolean>
  readonly retrying: Accessor<boolean>
  dismissBanner(): void
  read<T>(work: () => Promise<T>): Promise<T>
  retry(): Promise<void>
}

const RESTART_GRACE_MS = 60_000
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 1000))

/** One outage state for the page and its retained editor, not one error per read. */
export function createHomeRecovery(initial: HomeStatus, resume: (installation: ProjectInstallation) => Promise<void>): HomeRecovery {
  const [state, setState] = createSignal<'ready' | 'restarting' | 'failed'>('ready')
  const [revision, setRevision] = createSignal(0)
  const [bannerDismissed, setBannerDismissed] = createSignal(false)
  const [retrying, setRetrying] = createSignal(false)
  let alive = true
  let since: number | undefined
  let wasReady = initial.state === 'ready'
  let installation = initial.open
  let homeId = initial.homeId
  let probing: Promise<boolean> | undefined
  const probe = (): Promise<boolean> => probing ??= (async () => {
    const status = await readHomeStatus(AbortSignal.timeout(2000))
    if (!alive) return false
    // Only a new Home process lost its open selection. An intentional engine stop stays stopped.
    const resumeInstallation = status?.homeId !== undefined && status.homeId !== homeId
      && (status.state === 'stopped' || status.state === 'failed')
      && (status.open === undefined || status.open.root === installation?.root) ? installation : undefined
    const unavailable = status === undefined || ((wasReady || since !== undefined) && status.state === 'starting')
      || (since !== undefined && status.state === 'failed') || resumeInstallation !== undefined
    if (unavailable) {
      since ??= Date.now()
      setState(Date.now() - since >= RESTART_GRACE_MS ? 'failed' : 'restarting')
      if (resumeInstallation) await resume(resumeInstallation).catch(() => undefined)
      return false
    }
    installation = status.open
    homeId = status.homeId
    wasReady ||= status.state === 'ready'
    if (since !== undefined) {
      since = undefined
      setState('ready')
      setBannerDismissed(false)
      setRevision((value) => value + 1)
    }
    return true
  })().finally(() => { probing = undefined })
  void (async () => {
    while (alive) {
      await pause()
      if (alive) await probe()
    }
  })()
  onCleanup(() => { alive = false })
  return {
    state,
    revision,
    bannerDismissed,
    retrying,
    dismissBanner: () => setBannerDismissed(true),
    async read<T>(work: () => Promise<T>): Promise<T> {
      while (alive) {
        if (state() === 'ready') {
          try { return await work() } catch (error) {
            // A healthy Home leaves answered request failures to their own surface.
            if (await probe()) throw error
          }
        }
        await pause()
      }
      throw new DOMException('The project view was closed', 'AbortError')
    },
    async retry() {
      if (retrying()) return
      setRetrying(true)
      try { await probe() } finally { setRetrying(false) }
    },
  }
}
