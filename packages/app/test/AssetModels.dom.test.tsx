// @vitest-environment happy-dom

import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { asConnectionId, createSignal as createCoreSignal, setLocale } from '@dinkster/core'
import { DinksterConnection, type ModelDownloadJob } from '@dinkster/client'
import { AssetModels } from '../src/asset-browser/asset-models.js'
import { createWorkflowApp } from './fixtures/workflow-app.js'
import '../src/locale.js'

afterEach(() => {
  document.body.replaceChildren()
  localStorage.clear()
  setLocale('en')
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** Opens a menu by its button and presses the item with this label. */
const choose = (trigger: Element | null | undefined, label: string) => {
  if (!trigger) throw new Error(`no menu for ${label}`)
  ;(trigger as HTMLButtonElement).click()
  const item = [...document.querySelectorAll<HTMLButtonElement>('.dinkster-menu-item')]
    .find((element) => (element.getAttribute('aria-label') ?? element.textContent?.trim()) === label)
  if (!item) throw new Error(`no menu item ${label} for ${(trigger as Element).getAttribute("aria-label")} in ${[...document.querySelectorAll('.dinkster-menu-item')].map((element) => element.textContent).join('|')} ${(trigger as Element).getAttribute('aria-expanded')}`)
  item.click()
}
const choosePlace = (root: Element, label: string) => choose(root.querySelector('.asset-place .dinkster-menu-trigger'), label)
const chooseOption = (root: Element, label: string) => choose(root.querySelector('button[aria-label="Sort and options"]'), label)
const chooseRowAction = (root: Element, name: string, label: string) => choose(root.querySelector(`button[aria-label="Actions: ${name}"]`), label)
const openType = (root: Element, label: string) => [...root.querySelectorAll<HTMLButtonElement>('[data-testid="asset-folder"]')]
  .find((row) => row.querySelector('.asset-folder-name')?.textContent === label)!.click()
const row = (root: Element, name: string) => [...root.querySelectorAll<HTMLButtonElement>('.dinkster-row-main')].find((button) => button.textContent?.includes(name))!
const names = (root: Element) => [...root.querySelectorAll('.dinkster-model-name')].map((name) => name.textContent)

describe('Models in the Assets panel', () => {
  it('sums filtered readers in one status and keeps progress while all readers wait for a run', async () => {
    const locations = [
      { id: 'Studio', path: '/models/studio', mode: 'read', visibility: 'default-on', mounts: ['checkpoints', 'loras'], enabled: true, active: true },
      { id: 'Archive', path: '/models/archive', mode: 'read', visibility: 'default-on', mounts: ['archive'], enabled: true, active: true },
    ]
    let phase: 'mixed' | 'waiting' | 'reading' = 'mixed'
    let ready = false
    let entryReads = 0
    let changed = (_progressOnly?: boolean) => {}
    const connection = new DinksterConnection({ id: asConnectionId('reading'), baseUrl: '', clientId: 'human', project: 'studio', fetchFn: async (input) => {
      const path = new URL(String(input), 'http://example.test').pathname
      if (path === '/api/models/settings') return Response.json({ settings: { version: 1, downloadLocation: null, locations }, locations, revision: 'one', project: 'studio', changesAllowed: true, restartRequired: false, pendingRemovals: [] })
      if (path === '/api/mounts') return Response.json({ mountChangesAllowed: false, mounts: ['checkpoints', 'loras', 'archive'].map((id) => ({
        id, mode: 'read', state: ready ? 'ready' : 'scanning', kind: 'model/checkpoint',
        ...(!ready ? { scanProgress: {
          filesDone: id === 'checkpoints' ? 2 : id === 'loras' ? 1 : 0, filesTotal: id === 'checkpoints' ? 7 : id === 'loras' ? 4 : 0,
          bytesDone: id === 'checkpoints' ? 3072 : id === 'loras' ? 1024 : 0, bytesTotal: id === 'checkpoints' ? 8192 : id === 'loras' ? 2048 : 0,
          elapsedSeconds: 1, waitingForRun: phase === 'waiting' || (phase === 'mixed' && id !== 'archive'),
        } } : {}),
      })) })
      if (path.endsWith('/entries')) {
        entryReads++
        return Response.json({ entries: [] })
      }
      throw new Error(`Unexpected route ${path}`)
    } })
    vi.spyOn(connection, 'onMountsChanged').mockImplementation((listener) => { changed = listener; return () => {} })
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <AssetModels connection={connection} kinds={<></>} />, root)
    const status = () => [...root.querySelectorAll<HTMLElement>('[role="status"]')].filter((element) => element.textContent?.includes('Reading model folders'))
    const progress = () => status()[0]!.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')
    try {
      await vi.waitFor(() => expect(status()).toHaveLength(1))
      expect(status()[0]!.textContent).toContain('3 of 11 files')
      expect(status()[0]!.textContent).not.toContain('Waiting for the run')
      expect(progress()).toBe('0.4')
      expect(root.textContent).not.toContain('No matching models')
      choosePlace(root, 'Studio')
      expect(status()[0]!.textContent).toContain('Waiting for the run')
      expect(status()[0]!.textContent).not.toContain('files')
      expect(progress()).toBe('0.4')
      choosePlace(root, 'Archive')
      expect(status()[0]!.textContent).not.toContain('Waiting for the run')
      expect(status()[0]!.textContent).not.toContain('files')
      expect(progress()).toBeNull()
      phase = 'waiting'
      const initialReads = entryReads
      changed(true)
      await vi.waitFor(() => expect(status()[0]!.textContent).toContain('Waiting for the run'))
      expect(entryReads).toBe(initialReads)
      expect(status()[0]!.textContent).not.toContain('files')
      choosePlace(root, 'All models')
      expect(status()).toHaveLength(1)
      expect(status()[0]!.textContent).toContain('Waiting for the run')
      expect(progress()).toBe('0.4')
      phase = 'reading'
      changed()
      await vi.waitFor(() => expect(status()[0]!.textContent).toContain('3 of 11 files'))
      await vi.waitFor(() => expect(entryReads).toBeGreaterThan(initialReads))
      expect(status()[0]!.textContent).not.toContain('Waiting for the run')
      ready = true
      changed()
      await vi.waitFor(() => expect(status()).toHaveLength(0))
      expect(root.textContent).toContain('No model folders')
    } finally { dispose(); root.remove() }
  })

  it('offers Add a model folder when no model folder is set', async () => {
    const connection = new DinksterConnection({ id: asConnectionId('none'), baseUrl: '', clientId: 'human', project: 'studio', fetchFn: async (input) => {
      const path = new URL(String(input), 'http://example.test').pathname
      if (path === '/api/models/settings') return Response.json({ settings: { version: 1, downloadLocation: null, locations: [] }, locations: [], revision: 'one', project: 'studio', changesAllowed: true, restartRequired: false, pendingRemovals: [] })
      if (path === '/api/mounts') return Response.json({ mountChangesAllowed: false, mounts: [] })
      throw new Error(`Unexpected route ${path}`)
    } })
    const added: unknown[] = []
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <AssetModels connection={connection} kinds={<></>} onAddModelFolder={() => added.push(true)} />, root)
    try {
      await vi.waitFor(() => expect(root.textContent).toContain('No model folders'))
      ;[...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Add a model folder')!.click()
      expect(added).toHaveLength(1)
    } finally { dispose(); root.remove() }
  })

  it('unites folder models with exact job versions and removes stopped lines when their records disappear', async () => {
    vi.useFakeTimers()
    const digest = `blake3:${'a'.repeat(64)}`
    let published = false
    let archiveUnavailable = false
    let settingsDenied = false
    const locations = ['studio', 'archive'].map((id) => ({ id, path: `/${id}`, mode: 'read', visibility: 'default-on', mounts: [id], enabled: true, active: true }))
    const connection = new DinksterConnection({ id: asConnectionId('jobs'), baseUrl: '', clientId: 'human', project: 'studio', fetchFn: async (input) => {
      const path = new URL(String(input), 'http://example.test').pathname
      if (path === '/api/models/settings' && settingsDenied) return new Response('Private access diagnostic', { status: 403 })
      if (path === '/api/models/settings') return Response.json({ settings: { version: 1, downloadLocation: null, locations }, locations, revision: 'one', project: 'studio', changesAllowed: true, restartRequired: false, pendingRemovals: [] })
      if (path === '/api/mounts') return Response.json({ mountChangesAllowed: false, mounts: locations.map((location) => ({ id: location.id, mode: 'read', state: 'ready', kind: 'model/checkpoint' })) })
      if (path.includes('/archive/') && archiveUnavailable) return new Response('Private folder diagnostic', { status: 503 })
      if (path === '/api/mounts/entries') {
        if (archiveUnavailable) return new Response('Private folder diagnostic', { status: 503 })
        return Response.json({ entries: [
          { name: 'alpha.safetensors', virtualPath: 'mounts/studio/alpha.safetensors', digest, size: 1024, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
          { name: 'zeta-alias.safetensors', virtualPath: 'mounts/studio/zeta-alias.safetensors', digest, size: 1024, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
          ...(published ? [{ name: 'alpha.safetensors', virtualPath: 'mounts/archive/alpha.safetensors', digest: `blake3:${'b'.repeat(64)}`, size: 1024, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' }] : []),
        ] })
      }
      if (path.endsWith('/entries')) return Response.json({ entries: path.includes('/studio/') || published ? [
        { name: 'alpha.safetensors', virtualPath: 'alpha.safetensors', digest: path.includes('/studio/') ? digest : `blake3:${'b'.repeat(64)}`, size: 1024, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
        ...(path.includes('/studio/') ? [{ name: 'zeta-alias.safetensors', virtualPath: 'mounts/studio/zeta-alias.safetensors', digest, size: 1024, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' }] : []),
      ] : [] })
      throw new Error(`Unexpected route ${path}`)
    } })
    const selection = { project: 'studio', provider: 'huggingface' as const, source: 'https://huggingface.co/example/model/resolve/main/alpha.safetensors',
      repo: 'example/model', revision: 'c'.repeat(40), file: 'alpha.safetensors', sha256: 'd'.repeat(64), size: 8192,
      license: 'apache-2.0', destination: '/archive/alpha.safetensors', mount: 'archive', kind: 'model/checkpoint' }
    const downloading: ModelDownloadJob = { ...selection, name: 'alpha.safetensors', digest: `blake3:${'b'.repeat(64)}`, jobId: 'active', status: 'downloading', received: 3072 }
    const stopped: ModelDownloadJob = { ...selection, name: 'beta.safetensors', file: 'beta.safetensors', jobId: 'stopped', status: 'failed', received: 1536 }
    const checking: ModelDownloadJob = { ...selection, kind: 'model/diffusion', name: 'gamma.safetensors', file: 'gamma.safetensors', mount: 'studio', jobId: 'checking', status: 'verifying', received: 8192 }
    const jobs = createCoreSignal<readonly ModelDownloadJob[]>([downloading, stopped, checking])
    const opened: ModelDownloadJob[] = []
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <AssetModels connection={connection} kinds={<></>} downloadJobs={jobs} onDownload={(job) => opened.push(job)} />, root)
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(names(root)).toEqual(['alpha.safetensors', 'beta.safetensors', 'gamma.safetensors'])
      expect(row(root, 'alpha.safetensors').textContent).toContain('Checkpoint, 1 of 2 installed')
      expect(row(root, 'gamma.safetensors').textContent).toContain('Diffusion model')
      row(root, 'alpha.safetensors').click()
      expect(root.querySelector('[role="progressbar"][aria-valuenow="0.375"]')).not.toBeNull()
      expect(root.textContent).toContain('38%, 3 of 8 KB')
      expect(root.textContent).not.toContain('Downloading')
      jobs.set([{ ...downloading, size: 0, received: 0 }, stopped, checking])
      expect(root.textContent).toContain('0 B')
      expect(root.textContent).not.toContain('of 0 B')
      expect(root.textContent).not.toContain('%')
      jobs.set([downloading, stopped, checking])
      expect(row(root, 'gamma.safetensors').textContent).toContain('Checking')
      expect(root.textContent).toContain(', not downloaded')
      openType(root, 'Checkpoints')
      expect(root.textContent).not.toContain('gamma.safetensors')
      expect(row(root, 'alpha.safetensors').textContent).toContain('Checkpoint, 1 of 2 installed')
      const installed = [...root.querySelectorAll<HTMLButtonElement>('.dinkster-row-main')].find((button) => button.textContent === 'studio1 KB')!
      expect(installed).toBeDefined()
      expect(row(root, 'archive').textContent).toContain('38%, 3 of 8 KB')
      installed.click()
      installed.focus()
      jobs.set(jobs.get().map((job) => ({ ...job })))
      expect(document.activeElement).toBe(installed)
      const facts = installed.closest('li')!.querySelector('dl')!
      expect([...facts.querySelectorAll('.asset-model-file')].map((path) => path.textContent)).toEqual(['alpha.safetensors', 'zeta-alias.safetensors'])
      expect([...facts.querySelectorAll('.dinkster-fact')].find((fact) => fact.querySelector('dt')?.textContent === 'model folder')?.querySelector('dd')?.textContent).toBe('studio')
      const aliases = [...facts.querySelectorAll('.dinkster-fact')].find((fact) => fact.querySelector('dt')?.textContent === 'Other names')!
      expect([...aliases.querySelectorAll('code .dinkster-visually-hidden')].map((path) => path.textContent)).toEqual(['zeta-alias.safetensors'])
      expect(row(root, 'beta.safetensors').textContent).toContain(', not downloaded')
      choosePlace(root, 'All models')
      expect(names(root)).toContain('gamma.safetensors')
      root.querySelector<HTMLButtonElement>('[aria-label="Download: beta.safetensors"]')!.click()
      expect(opened).toEqual([stopped])
      choosePlace(root, 'archive')
      expect(names(root)).toEqual(['alpha.safetensors', 'beta.safetensors'])
      expect(row(root, 'alpha.safetensors').textContent).not.toContain('1 KB')
      jobs.set([{ ...downloading, status: 'cancelled' }, stopped, checking])
      expect(root.textContent).not.toContain('Downloading')
      root.querySelector<HTMLButtonElement>('[aria-label="Download: alpha.safetensors"]')!.click()
      expect(opened.at(-1)?.digest).toBe(downloading.digest)
      jobs.set([{ ...downloading, status: 'completed', indexingPending: true }, checking])
      expect(names(root)).toEqual([])
      expect(root.textContent).not.toMatch(/not downloaded/i)
      await vi.advanceTimersByTimeAsync(0)
      published = true
      jobs.set([{ ...downloading, status: 'completed', indexingPending: false }, checking])
      await vi.advanceTimersByTimeAsync(0)
      expect(names(root)).toEqual(['alpha.safetensors'])
      expect(row(root, 'alpha.safetensors').textContent).toContain('1 KB')
      expect(root.textContent).not.toMatch(/not downloaded/i)
      jobs.set([checking])
      expect(names(root)).toEqual(['alpha.safetensors'])
      choosePlace(root, 'All models')
      expect(row(root, 'alpha.safetensors').textContent).toContain('2 versions')
      expect(row(root, 'alpha.safetensors').textContent).not.toContain('installed')
      archiveUnavailable = true
      jobs.set([{ ...downloading, status: 'completed' }, checking])
      await vi.advanceTimersByTimeAsync(0)
      const failure = root.querySelector<HTMLElement>('[role="alert"]')!
      expect(failure.textContent).toBe('Could not load models from archive. Retry')
      expect(root.textContent).not.toContain('Private folder diagnostic')
      expect(row(root, 'alpha.safetensors').textContent).toContain('1 KB')
      expect(row(root, 'alpha.safetensors').textContent).not.toContain('versions')
      archiveUnavailable = false
      failure.querySelector('button')!.click()
      await vi.advanceTimersByTimeAsync(0)
      expect(root.querySelector('[role="alert"]')).toBeNull()
      expect(row(root, 'alpha.safetensors').textContent).toContain('2 versions')
      settingsDenied = true
      jobs.set([{ ...downloading, status: 'completed', jobId: 'completed-after-access-change' }, checking])
      await vi.advanceTimersByTimeAsync(0)
      expect(root.querySelector('[role="alert"]')?.textContent).toContain('You do not have access')
      expect(root.querySelector('[role="alert"] button')).toBeNull()
      expect(root.textContent).not.toContain('Private access diagnostic')
    } finally { dispose(); root.remove() }
  })

  it('replaces account-owned models when the principal changes', async () => {
    let principal = 'previous'
    let jobsUnavailable = false
    let currentReads = 0
    let holdPrevious = false
    let finishPrevious: ((response: Response) => void) | undefined
    const job = (name: string): ModelDownloadJob => ({ name: `${name}-private.safetensors`, kind: 'model/checkpoint', project: 'default',
      provider: 'huggingface', source: `https://huggingface.co/example/model/resolve/main/${name}-private.safetensors`,
      repo: 'example/model', revision: 'c'.repeat(40), file: `${name}-private.safetensors`, sha256: 'd'.repeat(64),
      size: 8192, license: 'apache-2.0', destination: `/${name}/${name}-private.safetensors`, mount: name,
      jobId: `${name}-job`, status: 'failed', received: 317 })
    vi.stubGlobal('fetch', async (input: unknown) => {
      const path = new URL(String(input), 'http://example.test').pathname
      if (path === '/api/account') return Response.json({ available: true, canStartSignIn: true, signInUnavailableReason: null, signedIn: false, profile: null, signIn: { state: 'idle' }, principalRevision: principal })
      if (path === '/api/models/downloads') {
        if (principal === 'current') currentReads++
        if (holdPrevious && principal === 'previous') return new Promise<Response>((resolve) => { finishPrevious = resolve })
        return jobsUnavailable ? new Response('Unavailable', { status: 503 }) : Response.json({ instance: 'engine', jobs: [job(principal)] })
      }
      const locations = [{ id: principal, path: `/${principal}`, mode: 'read', visibility: 'default-on', mounts: [principal], enabled: true, active: true }]
      if (path === '/api/models/settings') return Response.json({ settings: { version: 1, downloadLocation: null, locations }, locations, revision: principal, project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] })
      if (path === '/api/mounts') return Response.json({ mountChangesAllowed: false, mounts: [{ id: principal, mode: 'read', state: 'ready', kind: 'model/checkpoint' }] })
      if (path.endsWith('/entries')) return Response.json({ entries: [{ name: `${principal}.safetensors`, virtualPath: `folder/${principal}.safetensors`, digest: `blake3:${'a'.repeat(64)}`, size: 1024, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' }] })
      return Response.json({})
    })
    const app = createWorkflowApp(null)
    const backend = app.backends.get()[0]!
    if (backend.protocol !== 'dinkster') throw new Error('Expected native backend')
    const connection = backend.connection
    await connection.api.identity.account()
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <AssetModels connection={connection} kinds={<></>} downloadJobs={app.modelDownloads.modelDownloadJobsFor(backend)} />, root)
    try {
      await vi.waitFor(() => expect(root.textContent).toContain('previous.safetensors'))
      await vi.waitFor(() => expect(root.textContent).toContain('previous-private.safetensors'))
      const previousController = app.modelDownloads.modelDownloadsFor(backend)
      jobsUnavailable = true
      await previousController.refresh()
      expect(root.textContent).toContain('previous-private.safetensors')
      holdPrevious = true
      const latePrevious = previousController.refresh()
      await vi.waitFor(() => expect(finishPrevious).toBeDefined())
      principal = 'current'
      await connection.api.identity.account()
      await vi.waitFor(() => expect(root.textContent).toContain('current.safetensors'))
      expect(root.textContent).not.toContain('previous')
      expect(currentReads).toBeGreaterThan(0)
      finishPrevious!(Response.json({ instance: 'engine', jobs: [job('previous')] }))
      await latePrevious
      expect(root.textContent).not.toContain('previous')
      row(root, 'current.safetensors').click()
      expect([...root.querySelectorAll('.asset-model-file')].map((path) => path.textContent)).toEqual(['folder/current.safetensors'])
      expect(root.textContent).toContain('model foldercurrent')
      jobsUnavailable = false
      await app.modelDownloads.modelDownloadsFor(backend).refresh()
      expect(names(root)).toEqual(['current-private.safetensors', 'current.safetensors'])
      expect(root.textContent).not.toContain('previous')
    } finally { dispose(); app.dispose(); root.remove(); vi.unstubAllGlobals() }
  })

  it('ignores obsolete hide completions after a backend change', async () => {
    vi.useFakeTimers()
    for (const failed of [false, true]) {
      const replies: ((response: Response) => void)[] = []
      const writes: string[] = []
      const settings = new Map<string, unknown>()
      const connection = (id: string) => new DinksterConnection({
        id: asConnectionId(id), baseUrl: '', clientId: 'human', project: id,
        fetchFn: async (input) => {
          const path = new URL(String(input), 'http://example.test').pathname
          if (path.startsWith('/api/models/hidden/')) {
            writes.push(path)
            return new Promise<Response>((resolve) => replies.push(resolve))
          }
          if (path === '/api/models/settings') {
            const locations = [{ id: 'models', path: `/${id}`, mode: 'read', visibility: 'default-on', mounts: ['models'], enabled: true, active: true }]
            const state = { settings: { version: 1, downloadLocation: null, locations }, locations, revision: id, project: id, changesAllowed: true, restartRequired: false, pendingRemovals: [] }
            settings.set(id, state)
            return Response.json(state)
          }
          if (path === '/api/mounts') return Response.json({ mountChangesAllowed: false, mounts: [{ id: 'models', mode: 'read', state: 'ready', kind: 'model/checkpoint' }] })
          if (path.endsWith('/entries')) return Response.json({ entries: ['first', 'second'].map((name, index) => ({ name: `${id}-${name}.safetensors`, virtualPath: `${id}-${name}.safetensors`, digest: `blake3:${(index ? 'b' : 'a').repeat(64)}`, size: 1024, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' })) })
          throw new Error(`Unexpected route ${path}`)
        },
      })
      const [current, setCurrent] = createSignal(connection('previous'))
      const root = document.createElement('div')
      document.body.append(root)
      const dispose = render(() => <AssetModels connection={current()} kinds={<></>} />, root)
      const busy = () => root.querySelector('[data-testid="asset-models"]')?.getAttribute('aria-busy')
      try {
        await vi.advanceTimersByTimeAsync(0)
        chooseRowAction(root, 'previous-first.safetensors', 'Hide in this project')
        expect(busy()).toBe('true')
        setCurrent(connection('current'))
        await vi.advanceTimersByTimeAsync(0)
        chooseRowAction(root, 'current-first.safetensors', 'Hide in this project')
        // While one change is in flight the menu does not offer another.
        expect(() => chooseRowAction(root, 'current-second.safetensors', 'Hide in this project')).toThrow('no menu item')
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        expect(writes).toEqual(['/api/models/hidden/previous', '/api/models/hidden/current'])
        replies[0]!(failed ? new Response('Obsolete failure', { status: 503 }) : Response.json(settings.get('previous')))
        await vi.advanceTimersByTimeAsync(0)
        expect(busy()).toBe('true')
        expect(root.querySelector('[role="alert"]')).toBeNull()
        expect(root.querySelector('.dinkster-toast')?.textContent).not.toContain('previous')
        replies[1]!(new Response('Current failure', { status: 503 }))
        await vi.advanceTimersByTimeAsync(0)
        expect(root.querySelector('[role="alert"]')?.textContent).toContain('Model visibility could not be changed.')
        expect(busy()).toBe('false')
      } finally { dispose(); root.remove() }
    }
  })

  it('keeps the current backend models when an earlier folder read finishes or fails late', async () => {
    vi.useFakeTimers()
    for (const failed of [false, true]) {
      let finish!: (response: Response) => void
      const pending = new Promise<Response>((resolve) => { finish = resolve })
      const connection = (id: string, delayed: boolean) => new DinksterConnection({
        id: asConnectionId(id), baseUrl: '', clientId: 'human', project: id,
        fetchFn: async (input) => {
          const path = new URL(String(input), 'http://example.test').pathname
          if (path === '/api/models/settings') {
            const locations = [{ id: 'models', path: `/${id}`, mode: 'read', visibility: 'default-on', mounts: ['models'], enabled: true, active: true }]
            return Response.json({ settings: { version: 1, downloadLocation: null, locations }, locations, revision: id, project: id, changesAllowed: true, restartRequired: false, pendingRemovals: [] })
          }
          if (path === '/api/mounts') return Response.json({ mountChangesAllowed: false, mounts: [{ id: 'models', mode: 'read', state: 'ready', kind: 'model/checkpoint' }] })
          if (path.endsWith('/entries')) return delayed ? pending : Response.json({ entries: [{ name: `${id}.safetensors`, virtualPath: `${id}.safetensors`, digest: `blake3:${'a'.repeat(64)}`, size: 1024, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' }] })
          throw new Error(`Unexpected route ${path}`)
        },
      })
      const [current, setCurrent] = createSignal(connection('previous', true))
      const root = document.createElement('div')
      document.body.append(root)
      const dispose = render(() => <AssetModels connection={current()} kinds={<></>} />, root)
      try {
        await vi.advanceTimersByTimeAsync(199)
        expect(root.textContent).not.toContain('Reading models')
        await vi.advanceTimersByTimeAsync(1)
        expect(root.textContent).toContain('Reading models')
        setCurrent(connection('current', false))
        await vi.advanceTimersByTimeAsync(0)
        expect(names(root)).toEqual(['current.safetensors'])
        finish(failed ? new Response('Previous folder unavailable', { status: 503 }) : Response.json({ entries: [{ name: 'previous.safetensors', virtualPath: 'previous.safetensors', digest: `blake3:${'b'.repeat(64)}`, size: 2048, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' }] }))
        await vi.advanceTimersByTimeAsync(0)
        expect(names(root)).toEqual(['current.safetensors'])
        expect(root.querySelector('[role="alert"]')).toBeNull()
        row(root, 'current.safetensors').click()
        expect([...root.querySelectorAll('.asset-model-file')].map((path) => path.textContent)).toEqual(['current.safetensors'])
        expect(root.textContent).not.toContain('/previous')
      } finally { dispose(); root.remove() }
    }
  })

  it('opens the model folder Storage asks for, hides the chosen copy in its project, and shows it again', async () => {
    const digest = `blake3:${'a'.repeat(64)}`
    const otherDigest = `blake3:${'b'.repeat(64)}`
    const locations = ['studio', 'archive'].map((id) => ({ id, path: `/${id}`, mode: 'read' as const, visibility: 'default-on' as const, mounts: [id], enabled: true, active: true }))
    let hidden = false
    let rejectHide = true
    const writes: unknown[] = []
    const state = () => ({ settings: { version: 1, downloadLocation: null, locations }, locations, revision: 'first', project: 'commercial', changesAllowed: true, restartRequired: false, pendingRemovals: [],
      hiddenModels: hidden ? [{ name: 'zeta.safetensors', kind: 'model/checkpoint', identities: [digest] }] : [] })
    const connection = new DinksterConnection({ id: asConnectionId('library'), baseUrl: '', clientId: 'human', project: 'commercial', fetchFn: async (input, init) => {
      const url = new URL(String(input), 'http://example.test')
      if (url.pathname === '/api/models/hidden/commercial') {
        if (init?.method === 'DELETE') {
          expect(init.body).toBeUndefined()
          writes.push({ identity: url.searchParams.get('identity') })
          hidden = false
          return Response.json(state())
        }
        writes.push(JSON.parse(String(init?.body)))
        if (rejectHide) return new Response('Unavailable', { status: 503 })
        hidden = true
        return Response.json(state())
      }
      if (url.pathname === '/api/models/settings') return Response.json(state())
      if (url.pathname === '/api/mounts') return Response.json({ mountChangesAllowed: false, mounts: locations.map((location) => ({ id: location.id, mode: 'read', state: location.id === 'archive' ? 'scanning' : 'ready', kind: 'model/checkpoint' })) })
      if (url.pathname === '/api/mounts/entries') {
        const entries = hidden ? [] : [
          { name: 'alpha.safetensors', virtualPath: 'mounts/studio/alpha.safetensors', digest, size: 1024, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
          { name: 'unique.safetensors', virtualPath: 'mounts/studio/unique.safetensors', digest: otherDigest, size: 2048, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
          { name: 'zeta.safetensors', virtualPath: 'mounts/archive/renamed/zeta.safetensors', digest, size: 1024, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
        ]
        const filterKind = url.searchParams.get('kind')
        return Response.json({ entries: entries.filter((entry) => !filterKind || (filterKind.endsWith('/*') ? entry.kind.startsWith(filterKind.slice(0, -1)) : entry.kind === filterKind)) })
      }
      if (url.pathname.endsWith('/entries')) {
        const archive = url.pathname.includes('/archive/')
        const entries = hidden ? [] : [
          { name: archive ? 'zeta.safetensors' : 'alpha.safetensors', virtualPath: archive ? 'renamed/zeta.safetensors' : 'alpha.safetensors', digest, size: 1024, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
          ...(!archive ? [{ name: 'unique.safetensors', virtualPath: 'unique.safetensors', digest: otherDigest, size: 2048, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' }] : []),
        ]
        return Response.json({ entries: entries.filter((entry) => !url.searchParams.has('kind') || entry.kind === url.searchParams.get('kind')) })
      }
      throw new Error(`Unexpected route ${url.pathname}`)
    } })
    const [focus, setFocus] = createSignal<{ readonly modelLocationId: string }>({ modelLocationId: 'studio' })
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <AssetModels connection={connection} kinds={<></>} focus={focus()} />, root)
    const place = () => [...root.querySelectorAll('.asset-place .asset-place-name')].map((word) => word.textContent).join(' > ')
    try {
      await vi.waitFor(() => expect(names(root)).toEqual(['alpha.safetensors', 'unique.safetensors']))
      expect(place()).toBe('studio')
      choosePlace(root, 'All models')
      await vi.waitFor(() => expect(names(root)).toEqual(['alpha.safetensors', 'unique.safetensors']))
      choosePlace(root, 'archive')
      await vi.waitFor(() => expect(names(root)).toEqual(['alpha.safetensors']))
      setFocus({ modelLocationId: 'studio' })
      await vi.waitFor(() => expect(names(root)).toEqual(['alpha.safetensors', 'unique.safetensors']))
      const search = root.querySelector<HTMLInputElement>('input[type="search"]')!
      search.value = 'unique'
      search.dispatchEvent(new Event('input', { bubbles: true }))
      await vi.waitFor(() => expect(names(root)).toEqual(['unique.safetensors']))
      setFocus({ modelLocationId: 'archive' })
      await vi.waitFor(() => {
        expect(search.value).toBe('')
        expect(names(root)).toEqual(['alpha.safetensors'])
      })
      expect(root.textContent).toContain('Reading model folders')
      row(root, 'alpha.safetensors').click()
      await vi.waitFor(() => expect(root.textContent).toContain('renamed/zeta.safetensors'))
      chooseRowAction(root, 'alpha.safetensors', 'Hide in this project')
      expect(writes).toHaveLength(1)
      expect(root.querySelector('.dinkster-confirmation')).toBeNull()
      await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain('Model visibility could not be changed.'))
      expect(root.textContent).toContain('renamed/zeta.safetensors')
      rejectHide = false
      chooseRowAction(root, 'alpha.safetensors', 'Hide in this project')
      await vi.waitFor(() => expect(root.querySelector('.dinkster-models')).toBeNull())
      expect(writes).toEqual(Array.from({ length: 2 }, () => ({ asset: { digest, name: 'zeta.safetensors', size: 1024, mediaType: 'application/x-safetensors', virtualPath: 'mounts/archive/renamed/zeta.safetensors' }, kind: 'model/checkpoint' })))
      await vi.waitFor(() => expect(root.querySelector('.dinkster-toast')?.textContent).toContain('Hidden in this project: alpha.safetensors'))
      chooseOption(root, 'Show hidden')
      expect(names(root)).toEqual(['zeta.safetensors'])
      expect(row(root, 'zeta.safetensors').textContent).toContain('Checkpoint, hidden in this project')
      chooseRowAction(root, 'zeta.safetensors', 'Show in this project')
      await vi.waitFor(() => expect(names(root)).toEqual(['alpha.safetensors']))
      expect(writes.at(-1)).toEqual({ identity: digest })
    } finally { dispose() }
  })

  it('copies a model\'s name, file, model folder and checksum, one block per version', async () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    const locations = [{ id: 'models', path: '/models', mode: 'read', visibility: 'default-on', mounts: ['models'], enabled: true, active: true }]
    const connection = new DinksterConnection({ id: asConnectionId('copy'), baseUrl: '', clientId: 'human', project: 'studio', fetchFn: async (input) => {
      const path = new URL(String(input), 'http://example.test').pathname
      if (path === '/api/models/settings') return Response.json({ settings: { version: 1, downloadLocation: null, locations }, locations, revision: 'one', project: 'studio', changesAllowed: true, restartRequired: false, pendingRemovals: [] })
      if (path === '/api/mounts') return Response.json({ mountChangesAllowed: false, mounts: [{ id: 'models', mode: 'read', state: 'ready', kind: 'model/checkpoint' }] })
      if (path.endsWith('/entries')) return Response.json({ entries: [
        { name: 'solo.safetensors', virtualPath: 'sdxl/solo.safetensors', digest: `blake3:${'a'.repeat(64)}`, size: 1024, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
        { name: 'pair.safetensors', virtualPath: 'fp16/pair.safetensors', digest: `blake3:${'b'.repeat(64)}`, size: 2048, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
        { name: 'pair.safetensors', virtualPath: 'fp8/pair.safetensors', digest: `blake3:${'c'.repeat(64)}`, size: 1024, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
      ] })
      throw new Error(`Unexpected route ${path}`)
    } })
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <AssetModels connection={connection} kinds={<></>} />, root)
    try {
      await vi.waitFor(() => expect(names(root)).toEqual(['pair.safetensors', 'solo.safetensors']))
      chooseRowAction(root, 'solo.safetensors', 'Copy details')
      expect(writeText).toHaveBeenLastCalledWith(`Name: solo.safetensors\nFile: sdxl/solo.safetensors\nModel folder: models\nChecksum: blake3:${'a'.repeat(64)}`)
      chooseRowAction(root, 'pair.safetensors', 'Copy details')
      expect(writeText.mock.lastCall![0].split('\n\n').sort()).toEqual([
        `Name: pair.safetensors\nFile: fp16/pair.safetensors\nModel folder: models\nChecksum: blake3:${'b'.repeat(64)}`,
        `Name: pair.safetensors\nFile: fp8/pair.safetensors\nModel folder: models\nChecksum: blake3:${'c'.repeat(64)}`,
      ])
    } finally { dispose(); root.remove() }
  })

  it('publishes fast model folders before slow folders finish and retains known rows when a reread fails', async () => {
    let resolveFast!: (r: Response) => void
    let resolveSlow!: (r: Response) => void
    let failAll = false
    const locations = [
      { id: 'fast', path: '/models/fast', mode: 'read', visibility: 'default-on', mounts: ['m-fast'], enabled: true, active: true },
      { id: 'slow', path: '/models/slow', mode: 'read', visibility: 'default-on', mounts: ['m-slow'], enabled: true, active: true },
    ]
    let emitMounts!: () => void
    const connection = new DinksterConnection({ id: asConnectionId('progressive-models'), baseUrl: '', clientId: 'human', project: 'studio', fetchFn: async (input) => {
      const path = new URL(String(input), 'http://example.test').pathname
      if (path === '/api/models/settings') return Response.json({ settings: { version: 1, downloadLocation: null, locations }, locations, revision: 'one', project: 'studio', changesAllowed: true, restartRequired: false, pendingRemovals: [] })
      if (path === '/api/mounts') return Response.json({ mountChangesAllowed: false, mounts: [
        { id: 'm-fast', mode: 'read', state: 'ready', kind: 'model/checkpoint' },
        { id: 'm-slow', mode: 'read', state: 'ready', kind: 'model/checkpoint' },
      ] })
      if (path === '/api/mounts/entries') return new Response('unsupported', { status: 503 })
      if (path === '/api/mounts/m-fast/entries') {
        if (failAll) return new Response('offline', { status: 503 })
        return new Promise<Response>((res) => { resolveFast = res })
      }
      if (path === '/api/mounts/m-slow/entries') {
        if (failAll) return new Response('offline', { status: 503 })
        return new Promise<Response>((res) => { resolveSlow = res })
      }
      throw new Error(`Unexpected route ${path}`)
    } })
    const origOnMounts = connection.onMountsChanged.bind(connection)
    connection.onMountsChanged = (listener) => {
      emitMounts = listener
      return origOnMounts(listener)
    }
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <AssetModels connection={connection} kinds={<></>} />, root)
    try {
      await vi.waitFor(() => expect(resolveFast).toBeDefined())
      resolveFast(Response.json({ entries: [
        { name: 'fast.safetensors', virtualPath: 'mounts/m-fast/fast.safetensors', digest: `blake3:${'1'.repeat(64)}`, size: 1024, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
      ] }))
      await vi.waitFor(() => expect(names(root)).toEqual(['fast.safetensors']))
      resolveSlow(Response.json({ entries: [
        { name: 'slow.safetensors', virtualPath: 'mounts/m-slow/slow.safetensors', digest: `blake3:${'2'.repeat(64)}`, size: 2048, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
      ] }))
      await vi.waitFor(() => expect(names(root)).toEqual(['fast.safetensors', 'slow.safetensors']))
      failAll = true
      emitMounts()
      await vi.waitFor(() => expect(root.textContent).toContain('Could not refresh models'))
      expect(names(root)).toEqual(['fast.safetensors', 'slow.safetensors'])
    } finally { dispose(); root.remove() }
  })

  it('publishes first-page combined catalog models before later pages settle', async () => {
    let resolveSecondPage!: (r: Response) => void
    let secondPageRequested = false
    const locations = [
      { id: 'fast', path: '/models/fast', mode: 'read', visibility: 'default-on', mounts: ['m-fast'], enabled: true, active: true },
      { id: 'slow', path: '/models/slow', mode: 'read', visibility: 'default-on', mounts: ['m-slow'], enabled: true, active: true },
    ]
    const connection = new DinksterConnection({ id: asConnectionId('combined-paginated-models'), baseUrl: '', clientId: 'human', project: 'studio', fetchFn: async (input) => {
      const url = new URL(String(input), 'http://example.test')
      if (url.pathname === '/api/models/settings') return Response.json({ settings: { version: 1, downloadLocation: null, locations }, locations, revision: 'one', project: 'studio', changesAllowed: true, restartRequired: false, pendingRemovals: [] })
      if (url.pathname === '/api/mounts') return Response.json({ mountChangesAllowed: false, mounts: [
        { id: 'm-fast', mode: 'read', state: 'ready', kind: 'model/checkpoint' },
        { id: 'm-slow', mode: 'read', state: 'ready', kind: 'model/checkpoint' },
      ] })
      if (url.pathname === '/api/mounts/entries') {
        const cursor = url.searchParams.get('cursor')
        if (!cursor) {
          return Response.json({
            entries: [
              { name: 'fast.safetensors', virtualPath: 'mounts/m-fast/fast.safetensors', digest: `blake3:${'1'.repeat(64)}`, size: 1024, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
            ],
            cursor: 'slow-next-page',
          })
        }
        if (cursor === 'slow-next-page') {
          secondPageRequested = true
          return new Promise<Response>((res) => { resolveSecondPage = res })
        }
      }
      throw new Error(`Unexpected route ${url.pathname}${url.search}`)
    } })
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <AssetModels connection={connection} kinds={<></>} />, root)
    try {
      await vi.waitFor(() => expect(secondPageRequested).toBe(true))
      await vi.waitFor(() => expect(names(root)).toEqual(['fast.safetensors']))
      resolveSecondPage(Response.json({
        entries: [
          { name: 'slow.safetensors', virtualPath: 'mounts/m-slow/slow.safetensors', digest: `blake3:${'2'.repeat(64)}`, size: 2048, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' },
        ],
      }))
      await vi.waitFor(() => expect(names(root)).toEqual(['fast.safetensors', 'slow.safetensors']))
    } finally { dispose(); root.remove() }
  })
})
