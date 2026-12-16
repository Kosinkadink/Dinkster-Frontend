/**
 * Built-in collection sources: packs (active backend's packs table joined
 * with node counts, icon thumbnails by descriptor presence) and history
 * (newest-first executions with status badges). Both are LIVE sources -
 * the corpus is re-derived per page request - and both rank their WHOLE
 * corpus for a query, never a loaded page. initialsOf is the shared
 * no-thumbnail fallback.
 */
import { resolveObjectURL } from 'node:buffer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { asPromptId, DINKSTER_SCHEMA_WIRE_VERSION, executionKey, type DinksterNodesPayload, type ExecutionRef } from '@dinkster/core'
import { buildDinksterRegistry } from '@dinkster/client'
import { AppState } from '../src/app-state.js'
import { historySource, packsSource, readCollectionViewMode, safeLocalStorage, templateAssetLines, templatesSource, writeCollectionViewMode } from '../src/collections.js';
(globalThis as { location?: unknown }).location = { protocol: 'http:', host: 'test' }

const nodesPayload: DinksterNodesPayload = {
  schemaVersion: DINKSTER_SCHEMA_WIRE_VERSION,
  dinkster: { version: '0.9.0', schemaWire: 2 },
  packs: {
    core: { displayName: 'Dinkster Core', version: '1.2.0' },
    'vhs.video': {
      displayName: 'Video Helper Suite',
      abbr: 'VHS',
      icon: { digest: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png' },
      version: '3.1.4',
      artifactDigest: 'sha256:' + 'b'.repeat(64),
      source: 'registry',
      publisher: 'kosinkadink',
      assets: [{ id: 'vae', name: 'Video VAE', digest: 'blake3:abc', kind: 'model/vae', size: 1572864 }],
    },
    'dev.local': { displayName: 'Scratch Pack', source: 'local:/home/u/pack' },
  },
  nodes: {
    'std.a': { displayName: 'A', pack: 'core', signature: 's1', body: [] },
    'std.b': { displayName: 'B', pack: 'core', signature: 's2', body: [] },
    'vhs.load': { displayName: 'Load Video', pack: 'vhs.video', signature: 's3', body: [] },
  },
}

let app: AppState

beforeEach(() => {
  app = new AppState()
})

const loadDinksterSchemas = (): void => {
  const backend = app.backends.get()[0]!
  backend.registry.set(buildDinksterRegistry(backend.id, nodesPayload))
}

const runRef = (prompt: string): ExecutionRef => ({
  connection: app.connection.id,
  prompt: asPromptId(prompt),
})

describe('persisted collection view mode', () => {
  const storageWith = (value: string | null): Pick<Storage, 'getItem'> => ({ getItem: () => value })
  it('reads a stored grid/list preference', () => {
    expect(readCollectionViewMode(storageWith('grid'), 'k', 'list')).toBe('grid')
    expect(readCollectionViewMode(storageWith('list'), 'k', 'grid')).toBe('list')
  })
  it('falls back after corrupt, absent, or inaccessible preferences', () => {
    expect(readCollectionViewMode(storageWith('broken'), 'k', 'grid')).toBe('grid')
    expect(readCollectionViewMode(storageWith(null), 'k', 'list')).toBe('list')
    expect(readCollectionViewMode({ getItem: () => { throw new Error('blocked') } }, 'k', 'list')).toBe('list')
    expect(readCollectionViewMode(undefined, 'k', 'grid')).toBe('grid')
  })
  it('writes the preference and swallows storage failures', () => {
    const writes: [string, string][] = []
    writeCollectionViewMode({ setItem: (key, value) => writes.push([key, value]) }, 'k', 'grid')
    expect(writes).toEqual([['k', 'grid']])
    expect(() => writeCollectionViewMode({ setItem: () => { throw new Error('blocked') } }, 'k', 'list')).not.toThrow()
  })
  it('treats a storage GLOBAL whose getter throws as absent (blocked/opaque contexts)', () => {
    // SecurityError comes from the localStorage property access itself,
    // before any getItem call - the read helpers never get a chance.
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() { throw new Error('SecurityError: storage is disabled') },
    })
    try {
      expect(safeLocalStorage()).toBeUndefined()
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage
    }
    expect(safeLocalStorage()).toBeUndefined() // absent global is also absent
  })
})

describe('packsSource', () => {
  it('maps the packs table with node counts, badges, and details', async () => {
    loadDinksterSchemas()
    const page = await packsSource(app).page({ query: '', limit: 10 })
    // Unfiltered browse is title-sorted.
    expect(page.items.map((e) => e.id)).toEqual(['core', 'vhs.video'])
    expect(page.total).toBe(2)

    const core = page.items[0]!
    expect(core.title).toBe('Dinkster Core')
    expect(core.subtitle).toBeUndefined()
    expect(core.badges).toBeUndefined()
    expect(core.thumbUrl).toBeUndefined()

    const vhs = page.items[1]!
    expect(vhs.badges).toBeUndefined()
    expect(vhs.thumbUrl).toBeUndefined()
    expect(vhs.thumbRender).toBeDefined()
    const icon = vi.spyOn(app.backends.get()[0]!.connection, 'fetchPackIcon').mockResolvedValue(new Blob(['icon pixels']))
    const abort = new AbortController()
    const iconUrl = await vhs.thumbRender!(abort.signal)
    expect(await resolveObjectURL(iconUrl)?.text()).toBe('icon pixels')
    abort.abort()
    expect(resolveObjectURL(iconUrl)).toBeUndefined()
    icon.mockRestore()
    expect(vhs.details).toContainEqual({ label: 'publisher', text: 'kosinkadink' })
    expect(JSON.parse(vhs.diagnostics!)).toMatchObject({ artifactDigest: 'sha256:' + 'b'.repeat(64), backend: app.backends.get()[0]!.label })
    expect(vhs.details).toContainEqual({ label: 'asset: Video VAE', text: 'model/vae - 1.5 MB' })
  })

  it('ranks the whole corpus for a query, not a loaded page', async () => {
    loadDinksterSchemas()
    // Page size 1: 'video' must still find vhs.video even though an
    // unfiltered first page would only have contained 'core'.
    const page = await packsSource(app).page({ query: 'video', limit: 1 })
    expect(page.items.map((e) => e.id)).toEqual(['vhs.video'])
  })

  it('reads a LIVE corpus: packs appear after the registry loads', async () => {
    const source = packsSource(app)
    expect((await source.page({ query: '', limit: 10 })).items).toEqual([])
    loadDinksterSchemas()
    expect((await source.page({ query: '', limit: 10 })).items).toHaveLength(2)
  })
})

describe('templateAssetLines', () => {
  it('joins pack-local asset ids and preserves a dangling id as raw text', () => {
    loadDinksterSchemas()
    expect(templateAssetLines({
      pack: 'vhs.video', id: 'starter', name: 'Starter', digest: 'sha256:x', assets: ['vae', 'missing-id'],
    }, app.backends.get()[0])).toEqual(['Video VAE - model/vae - 1.5 MB', 'missing-id'])
  })

  it('keeps model names intact and counts overlapping model and asset requirements once', async () => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, {
      ...nodesPayload,
      packs: {
        native: { displayName: 'Native', assets: [
          { id: 'vae', name: 'Video - VAE', digest: 'blake3:vae', size: 1572864 },
          { id: 'dit', name: 'Video DiT', digest: 'blake3:dit', size: 5242880 },
        ] },
      },
    }))
    vi.spyOn(backend.connection.api.catalog, 'templates').mockResolvedValue({ templates: [{
      pack: 'native', id: 'starter', name: 'Video starter', digest: 'sha256:a',
      tags: ['video'], models: ['Video - VAE', 'unknown-size'], assets: ['vae', 'dit', 'undeclared'],
    }] })
    vi.spyOn(backend.connection, 'guessAssets').mockImplementation(async (names) => names.map((query) => ({
      query, candidates: query === 'Video - VAE'
        ? [{ digest: 'blake3:vae', name: query, confidence: 'name', held: true }]
        : [],
    })))
    const page = await templatesSource(app).page({ query: 'video', limit: 10 })
    expect(page.items[0]?.details?.filter((item) => item.label === 'model missing').map((item) => item.text))
      .toEqual(['unknown-size', 'Video DiT', 'undeclared'])
    expect(page.items[0]?.ref).toMatchObject({
      template: { tags: ['video'] },
      models: [
        { name: 'Video - VAE', here: true, size: 1572864 },
        { name: 'unknown-size', here: false },
        { name: 'Video DiT', here: false, size: 5242880 },
        { name: 'undeclared', here: false },
      ],
    })
  })
})

describe('historySource', () => {
  it('lists executions newest-first with state and keeps diagnostic values off screen', async () => {
    const first = runRef('p-early')
    const second = runRef('p-late')
    app.store.apply({ kind: 'started', execution: first, timestamp: 1000 })
    app.store.apply({ kind: 'started', execution: second, timestamp: 2000 })
    app.store.apply({
      kind: 'nodeStates',
      execution: second,
      timestamp: 2500,
      nodes: { sampler: { state: 'running', executionArm: 'native', worker: 'render-box' } },
    })
    app.store.apply({ kind: 'completed', execution: first, timestamp: 3000 })

    const page = await historySource(app).page({ query: '', limit: 10 })
    expect(page.items.map((e) => e.id)).toEqual([executionKey(second), executionKey(first)])
    expect(page.items[0]!.subtitle).toMatch(/^Running, /)
    expect(page.items[1]!.subtitle).toMatch(/^Completed, /)
    expect(page.items[1]!.subtitle).not.toContain('p-early')
    expect(page.items[1]!.badges).toBeUndefined()
    expect(JSON.parse(page.items[0]!.diagnostics!)).toMatchObject({ nodes: { sampler: { worker: 'render-box' } } })
    expect(page.items.every((entry) => entry.details?.every((detail) => detail.label !== 'nodes'))).toBe(true)

    app.store.apply({ kind: 'nodeStates', execution: second, timestamp: 3500, nodes: {
      sampler: { state: 'done' }, firstCache: { state: 'cached' }, secondCache: { state: 'cached' },
    } })
    const measured = await historySource(app).page({ query: '', limit: 10 })
    expect(measured.items[0]!.details).toContainEqual({ label: 'nodes', text: '1 node ran, 2 from cache' })
  })

  it('shows failed state and keeps errors in the copied diagnostics', async () => {
    const ref = runRef('p-err')
    app.store.apply({ kind: 'started', execution: ref, timestamp: 1 })
    app.store.apply({
      kind: 'error',
      execution: ref,
      timestamp: 2,
      detail: { exceptionType: 'RuntimeError', exceptionMessage: 'boom', traceback: [] },
    })
    const page = await historySource(app).page({ query: '', limit: 10 })
    expect(page.items[0]!.subtitle).toMatch(/^Failed, /)
    expect(JSON.parse(page.items[0]!.diagnostics!).errors).toHaveLength(1)
  })

  it('labels an entry admitted from mid-run chatter unconfirmed instead of queued', async () => {
    const phantom = runRef('p-phantom')
    // First contact is a preview, so the store admits it unconfirmed.
    app.store.apply({
      kind: 'preview',
      execution: phantom,
      timestamp: 1,
      channel: 'comfy/preview-image',
      payload: new ArrayBuffer(16),
    })
    const page = await historySource(app).page({ query: '', limit: 10 })
    const row = page.items.find((item) => item.id === executionKey(phantom))!
    expect(row.subtitle).toMatch(/^Unconfirmed, /)
    expect(row.details).toContainEqual({ label: 'state', text: 'Unconfirmed' })
    // An observed run start confirms the entry and restores real status.
    app.store.apply({ kind: 'started', execution: phantom, timestamp: 2 })
    const after = await historySource(app).page({ query: '', limit: 10 })
    expect(after.items.find((item) => item.id === executionKey(phantom))!.subtitle).toMatch(/^Running, /)
  })
})
