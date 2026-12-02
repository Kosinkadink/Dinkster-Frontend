/**
 * URL-only backend add + native-first default: addBackendByUrl adds with
 * the DISCOVERED protocol (no manual choice), refuses unreachable/
 * unrecognized URLs with a named failure instead of dead rows, without
 * listing it in Problems. The same-origin default always uses the native connection.
 */
import { describe, expect, it } from 'vitest'
import { discoverBackend, type BackendDiscovery } from '@dinkster/client'
import type { Diagnostic } from '@dinkster/core'
import { AppState } from '../src/app-state.js'

// AppState builds its WS url from the page origin; give the node test env one.
;(globalThis as { location?: unknown }).location = { protocol: 'http:', host: 'test' }

const discovered =
  (result: BackendDiscovery) =>
  (_url: string): Promise<BackendDiscovery> =>
    Promise.resolve(result)

describe('addBackendByUrl', () => {
  it('adds a native backend when discovery says dinkster', async () => {
    const app = new AppState()
    const added = await app.addBackendByUrl('http://engine:3639/', {
      discover: discovered({ kind: 'dinkster', supervised: false }),
      start: false,
    })
    expect(added).toMatchObject({ baseUrl: 'http://engine:3639', protocol: 'dinkster' })
    expect(app.backends.get()).toHaveLength(2)
  })

  it('rejects a stock-only server without adding or persisting a bridge', async () => {
    const app = new AppState()
    const failures: Diagnostic[] = []
    const added = await app.addBackendByUrl('http://legacy:8188', {
      onFailure: (failure) => failures.push(failure),
      discover: (url) => discoverBackend(url, { fetchFn: async (url) => new Response(
        JSON.stringify(url.endsWith('/system_stats') ? { system: {}, devices: [] } : {}),
        { status: url.endsWith('/system_stats') ? 200 : 404, headers: { 'Content-Type': 'application/json' } },
      ) }),
      start: false,
    })
    expect(added).toBeUndefined()
    expect(app.backends.get()).toHaveLength(1)
    expect(failures).toContainEqual(expect.objectContaining({ code: 'backend.unrecognized' }))
    // The probed paths and statuses are not a workflow problem.
    expect(app.problems.get()).toEqual([])
  })

  it('refuses unreachable and unrecognized URLs with their detail', async () => {
    const app = new AppState()
    const failures: Diagnostic[] = []
    const onFailure = (failure: Diagnostic) => { failures.push(failure) }
    expect(
      await app.addBackendByUrl('http://down:1', {
        onFailure,
        discover: discovered({ kind: 'unreachable', detail: 'ECONNREFUSED' }),
        start: false,
      }),
    ).toBeUndefined()
    expect(
      await app.addBackendByUrl('/spa', {
        onFailure,
        discover: discovered({ kind: 'unrecognized', detail: 'server answered with HTML' }),
        start: false,
      }),
    ).toBeUndefined()
    expect(failures.map((p) => p.code)).toEqual(['backend.unreachable', 'backend.unrecognized'])
    expect(app.backends.get()).toHaveLength(1)
  })

  it('a discovery rejection becomes a named failure, never an unhandled throw', async () => {
    const app = new AppState()
    let problem: Diagnostic | undefined
    expect(
      await app.addBackendByUrl('http://weird:1', {
        onFailure: (failure) => { problem = failure },
        discover: () => Promise.reject(new Error('probe exploded')),
        start: false,
      }),
    ).toBeUndefined()
    expect(problem?.code).toBe('backend.discovery-failed')
    expect(problem?.message).toBe('The backend could not be found.')
    expect(app.backends.get()).toHaveLength(1)
  })

  it('still rejects duplicates through the underlying add', async () => {
    const app = new AppState()
    const failures: Diagnostic[] = []
    const opts = { discover: discovered({ kind: 'dinkster', supervised: false } as const), start: false, onFailure: (failure: Diagnostic) => { failures.push(failure) } }
    await app.addBackendByUrl('http://engine:3639', opts)
    expect(await app.addBackendByUrl('http://engine:3639', opts)).toBeUndefined()
    expect(failures.map((p) => p.code)).toEqual(['backend.duplicate'])
  })
})
