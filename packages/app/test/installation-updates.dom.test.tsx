import { expect, it, vi } from 'vitest'
import { desktopInstallationUpdates } from '../src/installation-updates.js'
import type { DesktopInfo } from '../src/desktop-bridge.js'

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
