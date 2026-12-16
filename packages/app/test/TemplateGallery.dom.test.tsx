// @vitest-environment happy-dom

import { createSignal, Show } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { asNodeId, DINKSTER_SCHEMA_WIRE_VERSION, type NodeSchema } from '@dinkster/core'
import { buildDinksterRegistry, RequestFailure, type ModelDownloadJob } from '@dinkster/client'
import { AppState } from '../src/app-state.js'
import { templatesSource } from '../src/collections.js'
import { TemplatesPage } from '../src/TemplatesPage.js'

;(globalThis as { location?: unknown }).location = { protocol: 'http:', host: 'test' }

function enter(control: HTMLInputElement, value: string): void {
  control.value = value
  control.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }))
}

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('Template collection', () => {
  it('normalizes template identity searches', async () => {
    const app = new AppState()
    const backend = app.libraryBackend()!
    vi.spyOn(backend.connection.api.catalog, 'templates').mockResolvedValue({
      templates: [
        {
          pack: 'native', id: 'sd15', name: 'Stable Diffusion 1.5', digest: 'sha256:a',
          family: 'dinkster.sd15', tags: ['starter'], description: '\u56fe\u50cf',
        },
        {
          pack: 'native', id: 'sdxl', name: 'Stable Diffusion XL', digest: 'sha256:b',
          family: 'dinkster.sdxl', tags: ['starter'],
        },
      ],
    })

    for (const [query, expected] of [
      ['SD 1.5', 'Stable Diffusion 1.5'],
      ['sd1.5', 'Stable Diffusion 1.5'],
      ['SD15', 'Stable Diffusion 1.5'],
      ['SDXL', 'Stable Diffusion XL'],
      ['Stable Diffusion XL', 'Stable Diffusion XL'],
      ['Stable-Diffusion XL', 'Stable Diffusion XL'],
      ['\u56fe\u50cf', 'Stable Diffusion 1.5'],
    ] as const) {
      const page = await templatesSource(app).page({ query, limit: 10 })
      expect(page.items.map((entry) => entry.title), query).toEqual([expected])
    }
    for (const query of ['stable', 'diffusion']) {
      const page = await templatesSource(app).page({ query, limit: 10 })
      expect(page.items.map((entry) => entry.title), query).toEqual([
        'Stable Diffusion 1.5',
        'Stable Diffusion XL',
      ])
    }
    const diffusion15 = await templatesSource(app).page({ query: 'diffusion 1.5', limit: 10 })
    expect(diffusion15.items.map((entry) => entry.title)).toEqual(['Stable Diffusion 1.5'])
  })

  it('groups templates by family and shows the exact missing model list', async () => {
    const app = new AppState()
    const backend = app.libraryBackend()!
    vi.spyOn(backend.connection.api.catalog, 'templates').mockResolvedValue({
      templates: [
        {
          pack: 'native', id: 'sd15', name: 'Stable Diffusion 1.5', digest: 'sha256:a',
          family: 'dinkster.sd15', models: ['present.safetensors'],
        },
        {
          pack: 'native', id: 'h3', name: 'MiniMax H3', digest: 'sha256:b',
          family: 'dinkster.minimax_h3', models: ['missing-dit.safetensors', 'missing-vae.safetensors'],
        },
      ],
    })
    vi.spyOn(backend.connection, 'guessAssets').mockImplementation(async (names) => names.map((query) => ({
      query,
      candidates: query === 'present.safetensors'
        ? [{ digest: 'blake3:x', name: query, confidence: 'name', held: true }]
        : [],
    })))
    const firstPage = await templatesSource(app).page({ query: '', limit: 1 })
    expect(firstPage.items.map((entry) => entry.title)).toEqual(['Stable Diffusion 1.5'])
    expect(firstPage.cursor).toBeDefined()
    const secondPage = await templatesSource(app).page({ query: '', limit: 1, cursor: firstPage.cursor! })
    expect(secondPage.items.map((entry) => entry.title)).toEqual(['MiniMax H3'])
    expect(secondPage.cursor).toBeUndefined()
    expect(secondPage.items[0]?.details).toEqual(expect.arrayContaining([
      { label: 'model missing', text: 'missing-dit.safetensors' },
      { label: 'model missing', text: 'missing-vae.safetensors' },
    ]))
  })
})

describe('TemplatesPage', () => {
  it('shows installed and registry sources with registry names before declared names and raw ids', async () => {
    const app = new AppState()
    const backend = app.libraryBackend()!
    backend.templatesEnabled.set(true)
    app.settings.register({ id: 'templates.registryUrl', name: 'Registry', type: 'string', defaultValue: 'https://registry.example' })
    backend.registry.set(buildDinksterRegistry(backend.id, {
      schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
      dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION },
      nodes: {},
      packs: {
        'installed-images': { displayName: 'Declared images' },
        'declared-tools': { displayName: 'Declared tools' },
      },
    }))
    const template = (pack: string, name: string) => ({ pack, id: name, name, digest: 'sha256:a' })
    vi.spyOn(backend.connection.api.catalog, 'templates').mockResolvedValue({ templates: [
      template('installed-images', 'Installed example'),
      template('declared-tools', 'Declared example'),
      template('unlisted-pack', 'Raw example'),
    ] })
    vi.spyOn(backend.connection, 'fetchModelSettings').mockResolvedValue({
      settings: { version: 1, locations: [], downloadLocation: null }, locations: [],
      revision: 'r1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input))
      if (url.pathname === '/index/templates') return Response.json({ templates: [
        { ...template('registry-images', 'Registry example'), version: '1.0.0' },
      ] })
      if (url.pathname === '/v1/packs') return Response.json(url.searchParams.has('cursor')
        ? { items: [{ name: 'registry-images', displayName: 'Registry images' }] }
        : { items: [{ name: 'installed-images', displayName: 'Published images' }], nextCursor: 'later' })
      return new Response(null, { status: 404 })
    })
    const host = document.createElement('div')
    document.body.append(host)
    const dispose = render(() => <TemplatesPage app={app} onOpen={async () => true}
      onBlank={() => {}} onOpenStorage={() => {}} />, host)
    try {
      for (const [title, name, source] of [
        ['Installed example', 'Published images', 'Installed pack'],
        ['Declared example', 'Declared tools', 'Installed pack'],
        ['Raw example', 'unlisted-pack', 'Installed pack'],
        ['Registry example', 'Registry images', 'Registry'],
      ]) {
        await vi.waitFor(() => expect(host.querySelector('[aria-label="Templates"]')?.textContent).toContain(title))
        ;[...host.querySelectorAll<HTMLElement>('[aria-label="Templates"] [role="option"]')]
          .find((option) => option.textContent?.includes(title!))!.click()
        const facts = host.querySelector('.dinkster-template-detail dl')!
        expect(facts.textContent).toBe(`Pack${name}From${source}`)
        expect(host.textContent).not.toContain('Built-in')
      }
    } finally { dispose(); app.dispose() }
  })

  it('draws the catalog independently of folder settings and retains it through local failure and retry', async () => {
    const app = new AppState()
    const backend = app.libraryBackend()!
    vi.spyOn(backend.connection, 'listLibrary').mockResolvedValue({ records: [] })
    backend.templatesEnabled.set(true)
    let refresh!: () => void
    vi.spyOn(backend.connection, 'onMountsChanged').mockImplementation((listener) => {
      refresh = listener
      return () => {}
    })
    vi.spyOn(backend.connection.api.catalog, 'templates').mockResolvedValue({ templates: [
      { pack: 'native', id: 'starter', name: 'Coordinated starter', digest: 'sha256:a', models: ['missing'] },
    ] })
    vi.spyOn(backend.connection, 'guessAssets').mockResolvedValue([])
    const settings = {
      settings: { version: 1 as const, locations: [], downloadLocation: null },
      locations: [], revision: 'r1', project: 'default', changesAllowed: true,
      restartRequired: false, pendingRemovals: [],
    }
    let answer!: (value: typeof settings) => void
    vi.spyOn(backend.connection, 'fetchModelSettings').mockReturnValue(new Promise((resolve) => { answer = resolve }))
    vi.spyOn(backend.connection, 'fetchTemplateBody').mockResolvedValue((await app.createWorkflow()).store.doc)
    const host = document.createElement('div')
    document.body.append(host)
    const dispose = render(() => <TemplatesPage app={app} onOpen={async () => true}
      onBlank={() => {}} onOpenStorage={() => {}} />, host)
    try {
      await vi.waitFor(() => expect(host.textContent).toContain('Coordinated starter'))
      expect(host.textContent).toContain('Checking...')
      expect(host.textContent).not.toContain('0 of 1 on this computer')
      expect([...host.querySelectorAll('button')].some((button) => button.textContent?.startsWith('Download'))).toBe(false)
      expect(host.querySelector('[data-group="all"]')?.textContent).toContain('1')
      expect(host.querySelector('.dinkster-skeleton')).toBeNull()
      const search = host.querySelector<HTMLInputElement>('input[type="search"]')!
      search.focus()
      answer(settings)
      await vi.waitFor(() => expect(host.textContent).toContain('No model folder yet'))
      expect(document.activeElement).toBe(search)
      expect(host.querySelector('[data-group="all"]')?.textContent).toContain('1')
      let failRefresh!: (reason: Error) => void
      vi.mocked(backend.connection.fetchModelSettings).mockReturnValueOnce(new Promise((_, reject) => { failRefresh = reject }))
      refresh()
      await vi.waitFor(() => expect(failRefresh).toBeDefined())
      expect(host.textContent).toContain('Coordinated starter')
      expect(document.activeElement).toBe(search)
      failRefresh(new Error('Refresh unavailable'))
      await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull())
      expect(host.textContent).toContain('Coordinated starter')
      expect(document.activeElement).toBe(search)
      vi.mocked(backend.connection.fetchModelSettings).mockResolvedValueOnce(settings)
      host.querySelector<HTMLButtonElement>('button[aria-label="Retry"]')!.click()
      await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).toBeNull())
      expect(host.textContent).toContain('Coordinated starter')
      vi.mocked(backend.connection.api.catalog.templates).mockResolvedValueOnce({ templates: [
        { pack: 'native', id: 'replacement', name: 'Replacement starter', digest: 'sha256:b' },
      ] })
      refresh()
      await vi.waitFor(() => expect(host.textContent).toContain('Replacement starter'))
      expect(host.textContent).not.toContain('Coordinated starter')
      expect(host.querySelector('[role="alert"]')).toBeNull()
      expect(host.querySelector('input[type="search"]')).toBe(search)
      let staleAnswer!: (value: typeof settings) => void
      vi.mocked(backend.connection.fetchModelSettings).mockReturnValueOnce(new Promise((resolve) => { staleAnswer = resolve }))
      refresh()
      await vi.waitFor(() => expect(staleAnswer).toBeDefined())
      const other = app.addBackend('http://templates-other.test', 'Other', false, 'dinkster', false)!
      if (other.protocol !== 'dinkster') throw new Error('Expected native backend')
      other.templatesEnabled.set(true)
      vi.spyOn(other.connection.api.catalog, 'templates').mockResolvedValue({ templates: [
        { pack: 'native', id: 'other', name: 'Other engine starter', digest: 'sha256:c' },
      ] })
      let otherAnswer!: (value: typeof settings) => void
      vi.spyOn(other.connection, 'fetchModelSettings').mockReturnValue(new Promise((resolve) => { otherAnswer = resolve }))
      vi.spyOn(other.connection, 'fetchTemplateBody').mockResolvedValue((await app.createWorkflow()).store.doc)
      app.setTabTarget(app.activeTab()!.id, other.id)
      await vi.waitFor(() => expect(otherAnswer).toBeDefined())
      expect(host.textContent).not.toContain('Replacement starter')
      await vi.waitFor(() => expect(host.textContent).toContain('Other engine starter'))
      expect(host.querySelector('.templates-page-folder-status')?.textContent).toBe('')
      otherAnswer(settings)
      await vi.waitFor(() => expect(host.textContent).toContain('Other engine starter'))
      staleAnswer(settings)
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      expect(host.textContent).toContain('Other engine starter')
      expect(host.textContent).not.toContain('Coordinated starter')
      expect(host.querySelector('[role="alert"]')).toBeNull()
      expect(host.querySelector('input[type="search"]')).toBe(search)
    } finally { dispose(); app.dispose() }
  })

  it('selects without opening, searches across groups and opens with missing models', async () => {
    const app = new AppState()
    const backend = app.libraryBackend()!
    vi.spyOn(backend.connection, 'listLibrary').mockResolvedValue({ records: [] })
    backend.templatesEnabled.set(true)
    let refresh!: () => void
    vi.spyOn(backend.connection, 'onMountsChanged').mockImplementation((listener) => {
      refresh = listener
      return () => {}
    })
    backend.registry.set(buildDinksterRegistry(backend.id, {
      schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
      dinkster: { version: 'test', schemaWire: 2 },
      nodes: {},
      packs: { native: { displayName: 'Native pack', assets: [
        { id: 'base', name: 'Base', digest: 'blake3:base', size: 8388608 },
        { id: 'vae', name: 'VAE', digest: 'blake3:vae', size: 2097152 },
      ] } },
    }))
    const schema: NodeSchema = {
      type: 'ModelLoader', displayName: 'Load models', category: 'test', source: 'v3', isOutputNode: false,
      body: ['base', 'vae', 'repeated'].map((id) => ({
        kind: 'input', id, optional: false, type: { kind: 'concrete', name: 'ASSET' },
        widget: { widgetType: 'ASSET', kind: id === 'base' ? 'model/checkpoint' : 'model/vae', options: {} },
      })),
    }
    backend.registry.set({ ...backend.registry.get()!, resolve: (type) => type === schema.type ? schema : undefined,
      schemas: new Map([[schema.type, schema]]) })
    const workflow = (await app.createWorkflow()).store.doc
    const vae = { digest: `blake3:${'a'.repeat(64)}`, name: 'VAE', size: 2097152,
      mediaType: 'application/octet-stream', virtualPath: 'models/VAE' }
    const otherVae = { ...vae, digest: `blake3:${'b'.repeat(64)}` }
    vi.spyOn(backend.connection, 'fetchTemplateBody').mockResolvedValue({ ...workflow, graphs: {
      [workflow.root]: { ...workflow.graphs[workflow.root]!, nodes: {
        loader: { id: asNodeId('loader'), type: schema.type, values: { base: 'Base', vae, repeated: otherVae } },
      } },
    } })
    const jobs = new Map<string, ModelDownloadJob>()
    const plan = { name: 'VAE', kind: 'model/vae', status: 'consent-required' as const,
      planId: 'vae', digest: vae.digest, project: 'default', provider: 'huggingface' as const,
      source: 'https://huggingface.co/example/model/resolve/main/vae.safetensors', repo: 'example/model',
      revision: 'c'.repeat(40), file: 'vae.safetensors', sha256: 'd'.repeat(64), size: vae.size,
      license: 'Apache-2.0', destination: '/models/vae.safetensors', mount: 'models' }
    vi.spyOn(backend.connection.api.models, "planDownload").mockResolvedValue(plan)
    vi.spyOn(backend.connection.api.models, "startDownload").mockImplementation(async () => {
      const job = { ...plan, jobId: 'vae-job', status: 'downloading' as const, received: plan.size / 4 }
      jobs.set(job.jobId, job)
      return job
    })
    vi.spyOn(backend.connection.api.models, "cancelDownload").mockImplementation(async (id) => {
      const job = { ...jobs.get(id)!, status: 'cancelled' as const }
      jobs.set(id, job)
      return job
    })
    vi.spyOn(backend.connection.api.models, "downloads").mockImplementation(async () => ({ instance: 'test', jobs: [...jobs.values()] }))
    vi.spyOn(backend.connection.api.catalog, 'templates').mockResolvedValue({ templates: [
      { pack: 'native', id: 'image', name: 'Image starter', description: '\u56fe\u50cf', digest: 'sha256:a', family: 'SD 1.5', tags: ['image'], assets: ['base', 'vae'] },
      { pack: 'native', id: 'video', name: 'Video starter', digest: 'sha256:b', tags: ['video'], models: ['unknown-size'] },
      { pack: 'native', id: 'list', name: 'Count a list', digest: 'sha256:c', tags: ['tool'] },
    ] })
    vi.spyOn(backend.connection, 'fetchModelSettings').mockResolvedValue({
      settings: { version: 1, locations: [], downloadLocation: null },
      locations: [{ id: 'models', path: '/models', mode: 'readwrite', visibility: 'always-on', mounts: ['models'], enabled: true, active: true }],
      revision: 'r1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
    })
    vi.spyOn(backend.connection, 'guessAssets').mockImplementation(async (names) => names.map((query) => ({
      query, candidates: query === 'Base' ? [{ digest: 'blake3:base', name: query, confidence: 'name', held: true }] : [],
    })))
    const host = document.createElement('div')
    document.body.append(host)
    const dispose = render(() => {
      const [opened, setOpened] = createSignal('Nothing opened')
      return <><TemplatesPage app={app}
        onOpen={async (entry) => { setOpened(entry.title); return true }}
        onBlank={() => setOpened('Blank workflow')} onOpenStorage={() => undefined} />
        <output>{opened()}</output></>
    }, host)
    const button = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === name)!
    const options = (label: string) => [...host.querySelectorAll<HTMLElement>(`[aria-label="${label}"] [role="option"]`)]
    try {
      await vi.waitFor(() => expect(options('Templates')).toHaveLength(3))
      expect(host.querySelector('.dinkster-template-detail')?.textContent).toContain('1 of 2 on this computer')
      expect(button('Download 1 model2 MB')).toBeDefined()
      const tabsBeforeReview = app.tabs.get().length
      button('Download 1 model2 MB').click()
      await vi.waitFor(() => expect(app.assetConsent.get()?.models?.map((model) => model.requirement)).toEqual([
        { name: 'Base', kind: 'model/checkpoint' },
        { name: 'VAE', kind: 'model/vae', asset: vae },
        { name: 'VAE', kind: 'model/vae', asset: otherVae },
      ]))
      expect(app.assetConsent.get()?.retry).toBeUndefined()
      expect(app.tabs.get()).toHaveLength(tabsBeforeReview)
      expect(app.store.executions.get().size).toBe(0)
      await app.assetConsent.get()!.reviewModel!(1)
      await app.assetConsent.get()!.downloadModel!(1)
      await vi.waitFor(() => expect(host.textContent).toContain('Downloading 1 model, 25%'))
      app.assetConsent.set(undefined)
      expect(host.textContent).toContain('Downloading 1 model, 25%')
      button('Stop').click()
      await vi.waitFor(() => expect(host.textContent).not.toContain('Downloading 1 model, 25%'))
      expect(jobs.get('vae-job')?.status).toBe('cancelled')
      const groupOptions = [...host.querySelectorAll<HTMLElement>('.dinkster-template-filter')]
      expect(groupOptions.map((item) => item.textContent)).toEqual(['All3', 'Image1', 'Video1', 'Loops and tools1', 'Other1', 'SD 1.51', 'No models1'])
      groupOptions.find((item) => item.dataset['group'] === 'makes:video')!.click()
      await vi.waitFor(() => expect(options('Templates')).toHaveLength(1))
      expect(host.querySelector('.dinkster-template-detail')?.textContent).toContain('unknown-size')
      expect(button('Download 1 model')).toBeDefined()
      expect(host.querySelector('output')?.textContent).toBe('Nothing opened')

      enter(host.querySelector<HTMLInputElement>('input[type="search"]')!, 'SD1.5')
      await vi.waitFor(() => expect(options('Templates').map((item) => item.textContent)).toEqual(['2 MBImage starterSD 1.5']))
      enter(host.querySelector<HTMLInputElement>('input[type="search"]')!, '\u56fe\u50cf')
      await vi.waitFor(() => expect(options('Templates')).toHaveLength(1))
      button('Use template').click()
      await vi.waitFor(() => expect(host.querySelector('output')?.textContent).toBe('Image starter'))
      const replacement = { ...vae, digest: `blake3:${'e'.repeat(64)}` }
      vi.mocked(backend.connection.fetchTemplateBody).mockResolvedValue({ ...workflow, graphs: {
        [workflow.root]: { ...workflow.graphs[workflow.root]!, nodes: {
          loader: { id: asNodeId('loader'), type: schema.type, values: { base: 'Base', vae: replacement, repeated: replacement } },
        } },
      } })
      vi.mocked(backend.connection.api.catalog.templates).mockResolvedValue({ templates: [
        { pack: 'native', id: 'image', name: 'Updated image starter', digest: 'sha256:updated', family: 'SD 1.5', assets: ['base', 'vae'] },
      ] })
      enter(host.querySelector<HTMLInputElement>('input[type="search"]')!, '')
      refresh()
      await vi.waitFor(() => expect(options('Templates')[0]?.textContent).toContain('Updated image starter'))
      button('Download 1 model2 MB').click()
      await vi.waitFor(() => expect(app.assetConsent.get()?.models?.map((model) => model.requirement)).toEqual([
        { name: 'Base', kind: 'model/checkpoint' },
        { name: 'VAE', kind: 'model/vae', asset: replacement },
      ]))
      backend.templatesEnabled.set(false)
      await vi.waitFor(() => expect(host.querySelector('[data-testid="templates-page"]')).toBeNull())
    } finally { dispose(); app.dispose() }
  })

  it('keeps folder setup in Storage and preserves an empty page with Blank workflow', async () => {
    const app = new AppState()
    const backend = app.libraryBackend()!
    backend.templatesEnabled.set(true)
    let refresh!: () => void
    vi.spyOn(backend.connection, 'onMountsChanged').mockImplementation((listener) => {
      refresh = listener
      return () => {}
    })
    let empty = false
    let failure: 'templates' | 'settings' | undefined = 'templates'
    vi.spyOn(backend.connection, 'fetchTemplateBody').mockResolvedValue(undefined)
    vi.spyOn(backend.connection.api.catalog, 'templates').mockImplementation(async () => {
      if (failure === 'templates') throw new RequestFailure('GET', '/api/templates', 503)
      return { templates: empty ? [] : [
        { pack: 'native', id: 'starter', name: 'Starter', digest: 'sha256:a', models: ['missing'] },
      ] }
    })
    vi.spyOn(backend.connection, 'guessAssets').mockResolvedValue([])
    vi.spyOn(backend.connection, 'fetchModelSettings').mockImplementation(async () => {
      if (failure === 'settings') throw new RequestFailure('GET', '/api/models/settings', 503)
      return {
        settings: { version: 1, locations: [], downloadLocation: null }, locations: [],
        revision: 'r1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
      }
    })
    const host = document.createElement('div')
    document.body.append(host)
    const dispose = render(() => {
      const [action, setAction] = createSignal('')
      const [visible, setVisible] = createSignal(true)
      return <><Show when={visible()}><TemplatesPage app={app} onOpen={async () => true}
        onBlank={() => setAction('Blank workflow')} onOpenStorage={() => setAction('Storage')} /></Show>
        <output>{action()}</output>
        <button onClick={() => { setVisible(false); empty = true; queueMicrotask(() => setVisible(true)) }}>Reload empty</button></>
    }, host)
    try {
      await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe('Could not load templates. Retry'))
      expect(host.textContent).not.toContain('GET /api/')
      expect(host.textContent).not.toContain('No templates yet')
      expect(host.querySelector('.dinkster-template-filter')).toBeNull()
      expect(host.querySelector('.dinkster-template-detail')).toBeNull()
      expect(host.querySelector('input[type="search"]')).not.toBeNull()
      failure = 'settings'
      ;[...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === 'Retry')!.click()
      await vi.waitFor(() => expect(host.textContent).toContain('Starter'))
      refresh()
      await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not read model folders'))
      expect(host.textContent).toContain('Starter')
      expect(host.textContent).not.toContain('No templates yet')
      failure = undefined
      host.querySelector<HTMLButtonElement>('button[aria-label="Retry"]')!.click()
      await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).toBeNull())
      await vi.waitFor(() => expect(host.textContent).toContain('No model folder yet'))
      expect(host.querySelector('form')).toBeNull()
      expect([...host.querySelectorAll('button')].some((button) => button.textContent?.startsWith('Download'))).toBe(false)
      ;[...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Open Storage')!.click()
      expect(host.querySelector('output')?.textContent).toBe('Storage')
      ;[...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Reload empty')!.click()
      await vi.waitFor(() => expect(host.querySelector('[role="status"]')?.textContent).toBe('No templates yet'))
      expect(host.querySelector('.dinkster-template-detail')).toBeNull()
      ;[...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Blank workflow')!.click()
      expect(host.querySelector('output')?.textContent).toBe('Blank workflow')
    } finally { dispose() }
  })
})
