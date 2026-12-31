import { expect, it, vi } from 'vitest'
import { render } from 'solid-js/web'
import { desktopInstallationUpdates, installationUpdateRead } from '../src/installation-updates.js'
import type { DesktopInfo } from '../src/desktop-bridge.js'
import { dataChanged, invalidateOnHomeStatus } from '../src/data-invalidation.js'
import { InstallationUpdates } from '../src/projects-page/InstallationsPage.js'

for (const obsolete of ['available', 'refused'] as const) {
  it(`replaces a pending discovery before its obsolete ${obsolete} reply arrives`, async () => {
    const root = `/retired-${obsolete}`
    let current = 1
    let plans = 0
    let receive!: (value: DesktopInfo) => void
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const info = (automaticChecks: boolean): DesktopInfo => ({ appVersion: '1', automaticChecks, update: { state: 'current', detail: '' } })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname === '/supervisor/status') return Response.json({ role: 'home', protocol: 1, homeId: root, state: 'stopped' })
      if (url.pathname === '/supervisor/installations') return Response.json({ installations: [{ root }] })
      if (url.pathname.endsWith('/facts')) return Response.json({ root, current, host: { kind: 'local' }, build: { source: 'published' } })
      if (url.pathname.endsWith('/update')) {
        const requested = current
        if (++plans === 2) {
          await gate
          if (obsolete === 'refused') return Response.json({ error: 'gone' }, { status: 404 })
        }
        if (plans === 4 && obsolete === 'refused') return Response.json({ error: 'offline' }, { status: 503 })
        return Response.json({ activeJob: null, plan: { root, stale: false, refusal: null,
          components: [], choices: requested === 1 ? [{ id: 'runtime' }, { id: 'pack' }] : obsolete === 'refused' ? [{ id: 'remaining' }] : [],
        } })
      }
      throw new Error(url.pathname)
    }))
    vi.stubGlobal('dinksterDesktop', { locale: async () => 'en', info: async () => info(true),
      windowContext: async () => ({ id: 'primary', kind: 'primary' }),
      onInfo: (listener: typeof receive) => { receive = listener; return () => {} },
    })
    const discovery = desktopInstallationUpdates()!
    const stop = discovery.retain()
    const flush = async () => { for (let index = 0; index < 100; index++) await Promise.resolve() }
    try {
      await flush()
      expect(discovery.available.get()).toBe(2)
      receive(info(false))
      receive(info(true))
      await flush()
      expect(plans).toBe(2)
      current = 2
      dataChanged('', 'installation-facts', 'installation-update')
      await flush()
      expect(plans).toBe(3)
      expect(discovery.available.get()).toBe(obsolete === 'refused' ? 1 : 0)
      release()
      await flush()
      expect(discovery.available.get()).toBe(obsolete === 'refused' ? 1 : 0)
      expect(plans).toBe(3)
      dataChanged('', 'installation-facts', 'installation-update')
      await discovery.check()
      expect(plans).toBe(4)
      expect(discovery.available.get()).toBe(obsolete === 'refused' ? 1 : 0)
    } finally {
      release()
      stop()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })
}

for (const resume of ['re-enable', 're-retain'] as const) {
  it(`refreshes an expired feed on ${resume} without an installation change`, async () => {
    vi.useFakeTimers()
    const root = `/published-${resume}`
    let automaticChecks = true
    let changed = true
    let plans = 0
    let receive!: (value: DesktopInfo) => void
    const info = (): DesktopInfo => ({ appVersion: '1', automaticChecks, update: { state: 'current', detail: '' } })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname === '/supervisor/status') return Response.json({ role: 'home', protocol: 1, homeId: resume, state: 'stopped' })
      if (url.pathname === '/supervisor/installations') return Response.json({ installations: [{ root }] })
      if (url.pathname.endsWith('/facts')) return Response.json({ root, current: 1,
        host: { kind: 'local' }, build: { source: 'published' },
      })
      if (url.pathname.endsWith('/update')) {
        plans++
        return Response.json({ activeJob: null, plan: { root, stale: false, refusal: null,
          components: [{ kind: 'engine', changed }], choices: changed ? [{ id: 'runtime' }, { id: 'pack' }] : [],
        } })
      }
      throw new Error(url.pathname)
    }))
    vi.stubGlobal('dinksterDesktop', { locale: async () => 'en', info: async () => info(),
      windowContext: async () => ({ id: 'primary', kind: 'primary' }),
      onInfo: (listener: typeof receive) => { receive = listener; return () => {} },
    })
    const discovery = desktopInstallationUpdates()!
    let stop = discovery.retain()
    const flush = async () => { for (let index = 0; index < 100; index++) await Promise.resolve() }
    try {
      await flush()
      expect(plans).toBe(1)
      expect(discovery.available.get()).toBe(2)
      if (resume === 're-enable') {
        automaticChecks = false
        receive(info())
      } else {
        stop()
        stop = () => {}
      }
      changed = false
      await vi.advanceTimersByTimeAsync(31 * 60_000)
      expect(plans).toBe(1)
      if (resume === 're-enable') {
        automaticChecks = true
        receive(info())
      } else stop = discovery.retain()
      await flush()
      expect(discovery.available.get()).toBe(0)
      expect(plans).toBe(2)
    } finally {
      stop()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })
}

it('shares planning across engine readiness but retires an in-flight plan after activation', async () => {
  const root = '/generation-proof'
  let current = 1
  let plans = 0
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const firstPlan = { activeJob: null, plan: { root, stale: false, refusal: null,
    components: [{ kind: 'engine', changed: true }], choices: [{ id: 'runtime' }, { id: 'pack' }],
  } }
  const updatedPlan = { activeJob: null, plan: { root, stale: false, refusal: null, components: [], choices: [] } }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost')
    if (url.pathname === '/supervisor/status') return Response.json({ role: 'home', protocol: 1, homeId: 'generation-proof', state: 'stopped' })
    if (url.pathname === '/supervisor/installations') return Response.json({ installations: [{ root }] })
    if (url.pathname === '/supervisor/setup/active') return Response.json({ activeJob: null })
    if (url.pathname.endsWith('/facts')) return Response.json({ root, current,
      host: { kind: 'local' }, build: { source: 'published' },
    })
    if (url.pathname.endsWith('/update')) {
      const first = ++plans === 1
      if (first) await gate
      return Response.json(first ? firstPlan : updatedPlan)
    }
    throw new Error(url.pathname)
  }))
  vi.stubGlobal('dinksterDesktop', { locale: async () => 'en',
    info: async () => ({ appVersion: '1', automaticChecks: true, update: { state: 'current', detail: '' } }),
    windowContext: async () => ({ id: 'primary', kind: 'primary' }),
  })
  const discovery = desktopInstallationUpdates()!
  const stop = discovery.retain()
  const source = { installations: async () => ({ all: [{ root, engine: 'main', name: 'Main' }], engine: 'stopped' as const }) }
  const mount = document.createElement('div')
  document.body.append(mount)
  const dispose = render(() => <InstallationUpdates source={source} refreshRevision={0} />, mount)
  const flush = async () => { for (let index = 0; index < 100; index++) await Promise.resolve() }
  try {
    await flush()
    expect(plans).toBe(1)
    invalidateOnHomeStatus('', { homeId: 'generation-proof', state: 'starting' })
    invalidateOnHomeStatus('', { homeId: 'generation-proof', state: 'ready' })
    const sameGeneration = installationUpdateRead(root, 1)()
    await flush()
    expect(plans).toBe(1)
    current = 2
    dataChanged('', 'installation-facts', 'installation-update')
    const afterActivation = installationUpdateRead(root, 2)()
    expect((await afterActivation).plan).toEqual(updatedPlan.plan)
    expect(plans).toBe(2)
    release()
    await sameGeneration
    await flush()
    expect(discovery.available.get()).toBe(0)
    expect(mount.textContent).toContain('This installation is up to date.')
    expect(plans).toBe(2)
    expect((await installationUpdateRead(root, 2)()).plan).toEqual(updatedPlan.plan)
    invalidateOnHomeStatus('', { homeId: 'generation-proof', state: 'starting' })
    invalidateOnHomeStatus('', { homeId: 'generation-proof', state: 'ready' })
    await flush()
    expect((await installationUpdateRead(root, 2)()).plan).toEqual(updatedPlan.plan)
    expect(plans).toBe(2)
    dataChanged('', 'installation-facts', 'installation-update')
    await discovery.check()
    await flush()
    expect(plans).toBe(3)
  } finally {
    release()
    stop()
    dispose()
    mount.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
