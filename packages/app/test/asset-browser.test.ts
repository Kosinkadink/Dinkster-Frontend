import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDinksterRegistry, DinksterConnection, fetchMediaBlob } from '@dinkster/client'
import type { AssetView } from '../src/asset-view.js'
import { renderAssetPicture } from '../src/asset-browser/asset-picture.js'
import { asConnectionId, DINKSTER_SCHEMA_WIRE_VERSION } from '@dinkster/core'
import { assetSourcesStatus, committableAssetRef, isBrowserPreviewable, isCompatible, mediaKindForAccept } from '../src/asset-browser/helpers.js'
import { importAssetFile } from '../src/asset-browser/import-file.js'
import { FileImportError } from '../src/desktop-bridge.js'
import { assetCollectionSource, assetEntryOf, assetEntryPickable } from '../src/asset-browser/collection-adapter.js'
import { clearMetadataCache, inspectAssetMetadata } from '../src/asset-browser/metadata.js'
import { firstAssetFile, mountAssetSource, mountAssetSources, normalizeMountEntry } from '../src/asset-browser/mountAssetSource.js'
import { firstModelFile } from '../src/asset-browser/model-inventory.js'
import type { AssetBrowserItem, AssetSourceAdapter } from '../src/asset-browser/types.js'
import { initializeProjectScope } from '../src/projects.js'

const poster = vi.hoisted(() => vi.fn(async (_url: string, _mime: string) => 'data:image/png;base64,poster'))
vi.mock('../src/model3d-viewer.js', () => ({ renderModel3dPosterUrl: poster }))

const item = normalizeMountEntry('mount:m', 'm', { virtualPath: 'images/a.png', name: 'a.png', digest: 'blake3:a', size: 12, mediaType: 'image/png', kind: 'media/image' })
function previewFixture() {
  const entries = new Map<string, string>()
  const storage = { get length() { return entries.size }, key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value) } }
  vi.stubGlobal('localStorage', storage)
  const assetUrl = (digest: string) => `http://assets.test/${digest}`
  const authority = new AbortController()
  const assetAccess = (digest: string): AssetView => ({
    key: digest, url: assetUrl(digest), transport: undefined, signal: authority.signal,
    current: () => !authority.signal.aborted,
    blob: async (signal) => (await fetchMediaBlob(assetUrl(digest), { signal, mediaType: 'image/png' })).blob,
    bytes: async () => new ArrayBuffer(0),
  })
  const model = { ...item, digest: `blake3:${'a'.repeat(64)}`, name: 'model.glb', mediaType: 'model/gltf-binary' }
  return { entries, storage, authority, assetAccess, model }
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); initializeProjectScope('default') })

it.each(['accepted', 'revoked', 'aborted'] as const)(
  'loads image thumbnails from their backend URL and discards stale results: %s', async (scenario) => {
    const f = previewFixture()
    const digest = `blake3:${'b'.repeat(64)}`
    let admit!: () => void
    const admission = new Promise<void>((resolve) => { admit = resolve })
    const fetch = vi.fn(async () => {
      await admission
      return new Response(new Uint8Array([17, 31, 7]))
    })
    vi.stubGlobal('fetch', fetch)
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:owned-image')
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    const abort = new AbortController()
    const pending = renderAssetPicture(f.assetAccess(digest), 'image/png', abort.signal).then((url) => url, () => 'refused')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    expect(createUrl).not.toHaveBeenCalled()
    if (scenario === 'revoked') f.authority.abort()
    if (scenario === 'aborted') abort.abort()
    admit()
    expect(await pending).toBe(scenario === 'accepted' ? 'blob:owned-image' : 'refused')
    expect(createUrl).toHaveBeenCalledTimes(scenario === 'accepted' ? 1 : 0)
    if (scenario === 'accepted') {
      const blob = createUrl.mock.calls[0]![0] as Blob
      expect(blob.type).toBe('image/png')
      expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([17, 31, 7])
      expect(revokeUrl).not.toHaveBeenCalled()
      abort.abort()
      expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:owned-image')
    }
  },
)

it('renders model thumbnails from enrolled bytes and revokes the temporary source', async () => {
  const f = previewFixture()
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([17, 31, 7]))))
  const createUrl = vi.spyOn(URL, 'createObjectURL')
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  poster.mockImplementationOnce(async (url, mime) => {
    expect(url).toMatch(/^blob:/)
    return `${mime}:${url}`
  })
  expect(await renderAssetPicture(f.assetAccess(f.model.digest), f.model.mediaType, new AbortController().signal)).toMatch(/^model\/gltf-binary:blob:/)
  expect(revoke).toHaveBeenCalledWith(createUrl.mock.results[0]!.value)
})

describe('asset browser helpers', () => {
  it('uploads to the project default while its folder listing is unanswered', async () => {
    vi.stubGlobal('window', new EventTarget())
    const file = new File([new Uint8Array(12)], 'chosen.mp4', { type: 'video/mp4' })
    const asset = { digest: `blake3:${'d'.repeat(64)}`, name: file.name, mediaType: file.type,
      size: file.size, virtualPath: 'project-input/chosen.mp4' }
    const connection = new DinksterConnection({ id: asConnectionId('default-upload'), baseUrl: 'http://assets.test', clientId: 'test',
      fetchFn: async (url) => new URL(url).pathname === '/api/mounts'
        ? new Promise<Response>(() => {})
        : Response.json({ kind: 'media/video', asset }),
    })
    await expect(importAssetFile(file, {
      baseUrl: 'http://assets.test', connection, accept: ['video/*'], kind: 'media/video', destination: {},
      current: () => true, signal: new AbortController().signal,
    })).resolves.toEqual({ asset, existing: false })
  })

  it('refuses only byte uploads, before sending, when the live catalog says the engine takes none', async () => {
    const catalog = (header: Record<string, unknown>) =>
      buildDinksterRegistry(asConnectionId('uploads'), { nodes: {}, dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION, ...header } }).uploadLimits
    expect(catalog({})).toBe(false)
    expect(catalog({ uploadLimits: null })).toBeNull()
    const requests: string[] = []
    const connection = new DinksterConnection({ id: asConnectionId('no-uploads'), baseUrl: 'http://assets.test', clientId: 'test',
      fetchFn: async (url) => {
        requests.push(new URL(url).pathname)
        return Response.json({ schemaVersion: 1, epoch: 1, nodes: {}, dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION } })
      },
    })
    await connection.fetchSchemas()
    const file = new File(['x'], 'clip.mp4', { type: 'video/mp4' })
    const options = { baseUrl: 'http://assets.test', connection, accept: ['video/*'], kind: 'media/video', destination: {},
      current: () => true, signal: new AbortController().signal }
    vi.stubGlobal('window', new EventTarget())
    const refused = await importAssetFile(file, options).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(FileImportError)
    expect(refused).toMatchObject({ failure: { key: 'assets.import.uploadsUnavailable', retryable: false } })
    expect((refused as Error).cause).toMatchObject({ code: 'uploads-unavailable', kind: 'media/video' })
    expect(requests).toEqual(['/api/nodes'])
    // A native copy is not a byte upload, so the engine still judges it.
    const asset = { digest: `blake3:${'e'.repeat(64)}`, name: file.name, mediaType: file.type, size: 1, virtualPath: 'mounts/media/clip.mp4' }
    vi.stubGlobal('window', Object.assign(new EventTarget(), {
      location: { href: 'http://app.test/' },
      dinksterDesktop: {
        fileCapabilities: async () => ({ nativeFolderChoice: false, reveal: false }),
        chooseDirectory: async () => undefined,
        importFile: async () => ({ status: 'imported', asset }),
      },
    }))
    await expect(importAssetFile(file, options)).resolves.toEqual({ asset, existing: false })
    expect(requests).toEqual(['/api/nodes'])
  })

  it('imports 3D files through classified admission with their own cap and inferred MIME type', async () => {
    vi.stubGlobal('window', new EventTarget())
    const limits = { generic: 16, 'media/model3d': 64 }
    for (const [name, mediaType] of [['scene.glb', 'model/gltf-binary'], ['points.ply', 'model/ply']] as const) {
      const source = new File([new Uint8Array(64)], name)
      const asset = { digest: `blake3:${'c'.repeat(64)}`, name, mediaType, size: 64, virtualPath: `imports/${name}` }
      const requests: string[] = []
      const connection = new DinksterConnection({ id: asConnectionId('3d-upload'), baseUrl: 'http://assets.test', clientId: 'test',
        fetchFn: async (url, init) => {
          const target = new URL(url)
          if (target.pathname === '/api/nodes') return Response.json({ schemaVersion: 1, epoch: 1, nodes: {},
            dinkster: { version: 'test', schemaWire: DINKSTER_SCHEMA_WIRE_VERSION, uploadLimits: limits, uploadLimitsPartial: true } })
          requests.push(url)
          expect(target.pathname).toBe('/api/assets/media')
          expect(target.searchParams.get('kind')).toBe('media/model3d')
          expect(new Headers(init?.headers).get('Content-Type')).toBe(mediaType)
          expect(init?.body).toBe(source)
          const leaving = new Event('beforeunload', { cancelable: true })
          window.dispatchEvent(leaving)
          expect(leaving.defaultPrevented).toBe(false)
          return Response.json({ kind: 'media/model3d', asset })
        },
      })
      await connection.fetchSchemas()
      const options = { baseUrl: 'http://assets.test', connection, accept: [mediaType], kind: 'media/model3d',
        destination: { mount: 'imports' }, current: () => true, signal: new AbortController().signal }
      await expect(importAssetFile(source, options)).resolves.toEqual({ asset, existing: false })
      expect(requests).toHaveLength(1)
      await expect(importAssetFile(new File([new Uint8Array(65)], name), options)).rejects.toMatchObject({
        failure: { key: 'assets.import.limitModels', params: { name, size: '65 B', limit: '64 B' } },
        cause: { code: 'request-entity-too-large', kind: 'media/model3d', size: 65, maxBytes: 64 },
      })
      await expect(importAssetFile(source, { ...options, kind: undefined })).rejects.toMatchObject({
        failure: { key: 'assets.import.limitFiles', params: { name, limit: '16 B' } },
        cause: { code: 'request-entity-too-large', maxBytes: 16 },
      })
      expect(requests).toHaveLength(1)
      const leaving = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(leaving)
      expect(leaving.defaultPrevented).toBe(false)
    }
  })

  it('intersects MIME and semantic kind and rejects unprovable rows', () => {
    expect(isCompatible(item, ['image/*'], 'media/*')).toBe(true)
    expect(isCompatible(item, ['video/*'], 'media/*')).toBe(false)
    const { mediaType: _mediaType, ...withoutMediaType } = item
    expect(isCompatible(withoutMediaType, [], undefined)).toBe(false)
    const latent = { ...item, name: 'example.LATENT', mediaType: 'application/x-comfy-latent', kind: 'data/latent' }
    expect(isCompatible(latent, ['.latent'], 'data/latent')).toBe(true)
    expect(isCompatible({ ...latent, name: 'example.latent.bak' }, ['.latent'], 'data/latent')).toBe(false)
    expect(isCompatible(latent, ['.latent'], 'media/image')).toBe(false)
    const upscaler = { ...item, name: 'upscaler.safetensors', mediaType: 'application/octet-stream', kind: 'model/upscaler' }
    expect(isCompatible(upscaler, ['application/octet-stream'], 'model/upscale')).toBe(true)
    expect(isCompatible({ ...upscaler, kind: 'model/upscale' }, [], 'model/upscaler')).toBe(true)
    expect(isCompatible(upscaler, [], 'model/latent-upscaler')).toBe(false)
  })
  it('accepts video wildcard browse rows without admitting image or audio MIME types', () => {
    const video = { ...item, name: 'clip.webm', mediaType: 'video/webm', kind: 'media/video' }
    expect(isCompatible(video, ['video/*'], 'media/video')).toBe(true)
    expect(isCompatible(video, ['video/mp4'], 'media/video')).toBe(false)
    expect(isCompatible(item, ['video/*'], 'media/video')).toBe(false)
    expect(isCompatible({ ...video, mediaType: 'audio/wav', kind: 'media/audio' }, ['video/*'], 'media/video')).toBe(false)
    expect(isCompatible(video, ['*/*'], 'media/*')).toBe(true)
  })
  it('derives media compatibility from MIME when mounted rows omit kind', () => {
    const { kind: _kind, ...kindless } = item
    expect(isCompatible(kindless, ['image/*'], 'media/image')).toBe(true)
    expect(isCompatible(kindless, ['image/*'], 'media/*')).toBe(true)
    expect(isCompatible(kindless, ['image/*'], 'model/*')).toBe(false)
    expect(isCompatible({ ...kindless, mediaType: 'application/x-safetensors' }, [], 'model/*')).toBe(false)
  })
  it('derives a semantic scope only from homogeneous browser media MIME lists', () => {
    expect(mediaKindForAccept(['image/png', 'image/jpeg', 'image/webp'])).toBe('media/image')
    expect(mediaKindForAccept(['audio/*'])).toBe('media/audio')
    expect(mediaKindForAccept(['image/png', 'application/octet-stream'])).toBeUndefined()
    expect(mediaKindForAccept(['application/octet-stream'])).toBeUndefined()
    expect(mediaKindForAccept([])).toBeUndefined()
  })
  it('never accepts a folder row - the Choose guard rests on this (AP10)', () =>
    expect(isCompatible({ ...item, folder: true }, ['image/*'], 'media/*')).toBe(false))
  it('applies conservative image preview policy', () => {
    expect(isBrowserPreviewable(item)).toBe(true)
    expect(isBrowserPreviewable({ ...item, kind: 'model/lora' })).toBe(false)
    expect(isBrowserPreviewable({ ...item, mediaType: 'video/mp4' })).toBe(false)
  })
})

describe('asset -> collection adapter', () => {
  it('maps folder rows to navigation entries without a ref (AP10)', () => {
    const folder: AssetBrowserItem = { id: 'mount:m:sub', name: 'sub', folder: true, childCount: 3, virtualPath: 'sub', source: { id: 'mount:m', label: 'm' } }
    const entry = assetEntryOf(folder)
    expect(entry.folder).toEqual({ path: 'sub', count: 3 })
    expect(entry.ref).toBeUndefined()
    expect(entry.badges).toEqual(['folder', '3 items'])
    // and therefore the pick predicate can never accept it
    expect(assetEntryPickable([], undefined)(entry)).toBe(false)
  })
  it('refuses an entry missing a committed-AssetRef field: pickable means COMMITTABLE', () => {
    // A size-less row would render an enabled Choose whose commit silently
    // does nothing (the widget's boundary guard refuses it).
    const { size: _size, ...sizeless } = item
    expect(assetEntryPickable([], undefined)(assetEntryOf(sizeless))).toBe(false)
    expect(assetEntryPickable([], undefined)(assetEntryOf(item))).toBe(true)
  })
  it('refuses malformed sizes the ASSET widget validator would reject', () => {
    // Pickable derives from committableAssetRef, which requires a real
    // byte count (safe non-negative integer) - not merely a present size.
    // Malformed server/adapter data must hide the row, not let Choose
    // commit an AssetRef the widget boundary then refuses.
    const pickable = assetEntryPickable([], undefined)
    for (const size of [null, 'big', -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(pickable(assetEntryOf({ ...item, size: size as unknown as number }))).toBe(false)
    }
    expect(pickable(assetEntryOf({ ...item, size: 0 }))).toBe(true)
  })
  it('committableAssetRef yields the exact committed descriptor, defaulting virtualPath', () => {
    expect(committableAssetRef(item)).toEqual({
      digest: item.digest, name: item.name, size: item.size, mediaType: item.mediaType, virtualPath: item.virtualPath,
    })
    const { virtualPath: _vp, ...pathless } = item
    expect(committableAssetRef(pathless)?.virtualPath).toBe('')
    const { digest: _d, ...digestless } = item
    expect(committableAssetRef(digestless)).toBeUndefined()
    expect(committableAssetRef({ ...item, folder: true })).toBeUndefined()
  })
})

describe('asset collection source paging', () => {
  const folderRow: AssetBrowserItem = { id: 'mount:m:sub', name: 'sub', folder: true, virtualPath: 'sub', source: { id: 'mount:m', label: 'm' } }
  const adapterWith = (page: AssetSourceAdapter['page'], listFolder?: AssetSourceAdapter['listFolder']): AssetSourceAdapter => ({
    id: 'mount:m', label: 'm', sourceLabel: 'm',
    capabilities: { folders: listFolder !== undefined, query: true, kindFilter: true, thumbnails: true, actions: false },
    page,
    ...(listFolder !== undefined ? { listFolder } : {}),
  })

  it('prepends folder rows only on a fresh unqueried first page', async () => {
    const page = vi.fn().mockResolvedValue({ items: [item] })
    const listFolder = vi.fn().mockResolvedValue({ folders: [folderRow] })
    const source = assetCollectionSource(adapterWith(page, listFolder))
    const fresh = await source.page({ query: '', limit: 24 })
    expect(fresh.items.map((e) => e.id)).toEqual(['mount:m:sub', item.id])
    // appends must not repeat folder rows; a query result is mount-wide
    const appended = await source.page({ query: '', limit: 24, cursor: 'c2' })
    expect(appended.items.map((e) => e.id)).toEqual([item.id])
    const queried = await source.page({ query: 'cat', limit: 24 })
    expect(queried.items.map((e) => e.id)).toEqual([item.id])
    expect(listFolder).toHaveBeenCalledTimes(1)
  })

  it('prefers atomic page folders over separately listed folders', async () => {
    const atomic = { ...folderRow, id: 'mount:m:atomic', name: 'atomic', virtualPath: 'atomic' }
    const page = vi.fn().mockResolvedValue({ items: [item], folders: [atomic] })
    const listFolder = vi.fn().mockResolvedValue({ folders: [folderRow] })
    const result = await assetCollectionSource(adapterWith(page, listFolder)).page({ query: '', limit: 24 })
    expect(result.items.map((entry) => entry.id)).toEqual(['mount:m:atomic', item.id])
  })

  it('offers open-vocabulary kind options observed from unscoped browsing', async () => {
    const page = vi.fn().mockResolvedValue({ items: [item, { ...item, id: 'b', kind: 'future/thing' }] })
    const source = assetCollectionSource(adapterWith(page))
    const options = (): readonly string[] => source.filters![0]!.options().map((o) => o.value)
    expect(options()).toEqual([])
    await source.page({ query: '', limit: 24 })
    expect(options()).toEqual(['future/thing', 'media/image'])
  })

  it('fixes a picker kind at the source and offers no All kinds escape', async () => {
    const page = vi.fn().mockResolvedValue({ items: [item] })
    const source = assetCollectionSource(adapterWith(page), { fixedKind: 'model/checkpoint' })
    expect(source.filters).toBeUndefined()
    await source.page({ query: 'sd15', limit: 24, filters: { kind: '' } })
    expect(page).toHaveBeenCalledWith({ query: 'sd15', limit: 24, kind: 'model/checkpoint' })
  })
})

describe('mount source discovery', () => {
  it('finds the same GIF in an image-only mount for both loaders without admitting other images as video', async () => {
    const gif = { virtualPath: 'mounts/input/loop.gif', name: 'loop.gif', digest: 'blake3:g', size: 42, mediaType: 'image/gif', kind: 'media/image' }
    const connection = {
      listMounts: async () => [{ id: 'input', mode: 'read', state: 'ready', kinds: ['media/image'] }],
      listMountEntries: async () => ({ entries: [gif] }),
    } as unknown as DinksterConnection
    const accept = ['video/*', 'image/gif']
    const video = await firstAssetFile(connection, accept, 'media/video', 'name')
    expect(video?.digest).toBe(gif.digest)
    expect(video).toEqual(await firstAssetFile(connection, ['image/*'], 'media/image', 'name'))
    expect(isCompatible(item, accept, 'media/video')).toBe(false)
    expect(isCompatible({ ...item, ...gif }, ['video/*'], 'media/video')).toBe(false)
  })

  it('chooses the first compatible file in display order across pages and leaves an empty list empty', async () => {
    const newest = { virtualPath: 'mounts/input/z.png', name: 'z.png', digest: 'blake3:z', size: 27, mediaType: 'image/png', kind: 'media/image' }
    const older = { ...newest, virtualPath: 'mounts/input/a.png', name: 'a.png', digest: 'blake3:a' }
    const connection = {
      listMounts: async () => [{ id: 'input', mode: 'read', state: 'ready', kind: 'media/image' }],
      listMountEntries: async (_mount: string | undefined, options: { cursor?: string; sort?: string }) =>
        options.cursor === undefined ? { entries: [{ ...older, mediaType: 'image/tiff' }], cursor: 'next' }
          : { entries: options.sort === 'name' ? [older, newest] : [newest, older] },
    } as unknown as DinksterConnection
    expect(await firstAssetFile(connection, ['image/png'], 'media/image', 'newest')).toEqual({
      digest: 'blake3:z', name: 'z.png', size: 27, mediaType: 'image/png', virtualPath: 'mounts/input/z.png',
    })
    expect((await firstAssetFile(connection, ['image/png'], 'media/image', 'name'))?.name).toBe('a.png')
    expect(await firstAssetFile(connection, ['video/*'], 'media/image', 'newest')).toBeUndefined()
  })

  it('chooses model files by logical model name rather than mount scan order and ignores disabled folders', async () => {
    const file = (name: string, digest: string) => ({ name, virtualPath: `mounts/models/${name}`, digest: `blake3:${digest.repeat(64)}`,
      size: 31, mediaType: 'application/x-safetensors', kind: 'model/checkpoint' })
    const connection = {
      fetchModelSettings: async () => ({ locations: [{ enabled: false, mounts: ['disabled'] }, { enabled: true, mounts: ['models'] }] }),
      listMounts: async () => ['disabled', 'models'].map((id) => ({ id, mode: 'read', state: 'ready' })),
      listMountEntries: async (mount: string) => ({ entries: mount === 'disabled' ? [file('aaa.safetensors', 'a')]
        : [file('zeta.safetensors', 'b'), file('beta.safetensors', 'c')] }),
    } as unknown as DinksterConnection
    expect(await firstModelFile(connection, 'model/checkpoint')).toEqual({
      digest: `blake3:${'c'.repeat(64)}`, name: 'beta.safetensors', size: 31,
      mediaType: 'application/x-safetensors', virtualPath: 'mounts/models/beta.safetensors',
    })
    expect(await firstModelFile(connection, 'model/vae')).toBeUndefined()
  })

  it('browses ready and scanning mounts while excluding pending and failed mounts', async () => {
    // The live server exposed comfy-input and comfy-models as mode 'read';
    // a filter written against the invented 'readonly' vocabulary silently
    // hid both, leaving only comfy-output browsable.
    const listMountEntries = vi.fn().mockResolvedValue({ entries: [item.rawRef] })
    const connection = {
      listMounts: () => Promise.resolve([
        { id: 'comfy-input', mode: 'read', state: 'ready' },
        { id: 'comfy-models', mode: 'read', state: 'ready' },
        { id: 'comfy-output', mode: 'readwrite', state: 'ready' },
        { id: 'indexing', mode: 'read', state: 'scanning' },
        { id: 'queued', mode: 'read', state: 'pending' },
        { id: 'broken', mode: 'read', state: 'failed' },
      ]),
      listMountEntries,
    } as unknown as DinksterConnection
    const sources = await mountAssetSources(connection)
    expect(sources.map((source) => source.label)).toEqual(['comfy-input', 'comfy-models', 'comfy-output', 'indexing'])
    const scanningPage = await sources[3]!.page({ query: '', limit: 24 })
    expect(scanningPage.items.map((entry) => entry.name)).toEqual(['a.png'])
    expect(listMountEntries).toHaveBeenCalledWith('indexing', { path: '', recursive: false, limit: 24 })
  })

  it('scopes typed pickers to matching typed mounts and matching content in generic mounts', async () => {
    const listMountEntries = vi.fn((mountId: string, req: { kind?: string }) => Promise.resolve({
      entries: mountId === 'comfy-input' && req.kind === 'media/image' ? [item.rawRef] : [],
    }))
    const connection = {
      listMounts: () => Promise.resolve([
        { id: 'comfy-input', mode: 'read', state: 'ready' },
        { id: 'checkpoints', mode: 'read', state: 'ready', kind: 'model/checkpoint' },
        { id: 'vae', mode: 'read', state: 'ready', kind: 'model/vae' },
        { id: 'comfy-output', mode: 'readwrite', state: 'ready' },
        { id: 'indexing-empty', mode: 'read', state: 'scanning' },
      ]),
      listMountEntries,
    } as unknown as DinksterConnection
    const imageSources = await mountAssetSources(connection, 'media/image')
    expect(imageSources.map((source) => source.label)).toEqual(['comfy-input'])
    expect(listMountEntries).toHaveBeenNthCalledWith(1, 'comfy-input', { path: '', recursive: true, limit: 1, kind: 'media/image' })
    expect(listMountEntries).toHaveBeenNthCalledWith(2, 'comfy-output', { path: '', recursive: true, limit: 1, kind: 'media/image' })
    expect(listMountEntries).toHaveBeenNthCalledWith(3, 'indexing-empty', { path: '', recursive: true, limit: 1, kind: 'media/image' })

    listMountEntries.mockClear()
    const checkpointSources = await mountAssetSources(connection, 'model/checkpoint')
    expect(checkpointSources.map((source) => source.label)).toEqual(['checkpoints'])
    expect(listMountEntries).toHaveBeenCalledTimes(1)
  })

  it('keeps matching typed mounts when one generic-mount probe fails', async () => {
    const connection = {
      listMounts: () => Promise.resolve([
        { id: 'broken-generic', mode: 'read', state: 'ready' },
        { id: 'checkpoints', mode: 'read', state: 'ready', kind: 'model/checkpoint' },
      ]),
      listMountEntries: () => Promise.reject(new Error('probe failed')),
    } as unknown as DinksterConnection
    const sources = await mountAssetSources(connection, 'model/checkpoint')
    expect(sources.map((source) => source.label)).toEqual(['checkpoints'])
  })

  it('distinguishes unsettled discovery from a settled empty result', () => {
    // undefined sources = request in flight; [] = settled with nothing.
    // Collapsing the two rendered "loading readable mounts..." forever.
    expect(assetSourcesStatus(undefined, undefined)).toBe('loading')
    expect(assetSourcesStatus([], undefined)).toBe('empty')
    expect(assetSourcesStatus([{}], undefined)).toBe('ready')
    expect(assetSourcesStatus(undefined, 'GET /api/mounts failed: 500')).toBe('error')
    expect(assetSourcesStatus([{}], 'late error wins: the host must not show a browser over a reported failure')).toBe('error')
  })
})

describe('mount source folder navigation', () => {
  it('uses non-recursive folder pages and recursive search within the current folder', async () => {
    const listMountEntries = vi.fn()
      .mockResolvedValueOnce({ entries: [item.rawRef], folders: ['trips'], cursor: 'folder-next' })
      .mockResolvedValueOnce({ entries: [item.rawRef], cursor: 'search-next' })
      .mockResolvedValueOnce({ entries: [item.rawRef] })
    const source = mountAssetSource({ listMountEntries } as unknown as DinksterConnection, 'input')
    const signal = new AbortController().signal

    const folderPage = await source.page({ query: '', folder: 'photos', limit: 24, signal })
    const searchPage = await source.page({ query: 'moon', folder: 'photos', limit: 24, cursor: 'search-cursor' })
    await source.page({ query: '', folder: 'photos', limit: 24 })

    expect(source.capabilities.folders).toBe(true)
    expect(folderPage.folders).toEqual([expect.objectContaining({ name: 'trips', folder: true, virtualPath: 'photos/trips' })])
    expect(folderPage.cursor).toBe('folder-next')
    expect(searchPage.folders).toBeUndefined()
    expect(listMountEntries).toHaveBeenNthCalledWith(1, 'input', { path: 'photos', recursive: false, limit: 24, signal })
    expect(listMountEntries).toHaveBeenNthCalledWith(2, 'input', { q: 'moon', path: 'photos', recursive: true, cursor: 'search-cursor', limit: 24 })
    expect(listMountEntries).toHaveBeenNthCalledWith(3, 'input', { path: 'photos', recursive: false, limit: 24 })
  })
})

describe('metadata inspection ownership (AP10)', () => {
  beforeEach(() => clearMetadataCache())

  const sourceWith = (loadMetadata: AssetSourceAdapter['loadMetadata']): AssetSourceAdapter => ({
    id: 'mount:m', label: 'm', sourceLabel: 'm',
    capabilities: { folders: false, query: true, kindFilter: true, thumbnails: true, actions: false },
    page: () => Promise.resolve({ items: [] }),
    ...(loadMetadata ? { loadMetadata } : {}),
  })

  const run = async (p: {
    readonly outcome: Promise<unknown | undefined>
    readonly stillCurrent: boolean
    readonly digest: string
  }): Promise<ReturnType<typeof vi.fn>> => {
    const apply = vi.fn()
    await inspectAssetMetadata({
      backendId: 'b1',
      source: sourceWith(() => p.outcome),
      item: { ...item, digest: p.digest },
      stillCurrent: () => p.stillCurrent,
      apply,
    })
    return apply
  }

  it('applies metadata while its item is still the selection', async () => {
    const apply = await run({ outcome: Promise.resolve({ tensorCount: 17 }), stillCurrent: true, digest: 'blake3:own' })
    expect(apply).toHaveBeenCalledWith('ready', { tensorCount: 17 })
  })

  it('a stale completion never touches the rail (selection moved on)', async () => {
    const apply = await run({ outcome: Promise.resolve({ tensorCount: 17 }), stillCurrent: false, digest: 'blake3:stale' })
    expect(apply).not.toHaveBeenCalled()
  })

  it('a stale failure never writes its message over the new selection', async () => {
    const apply = await run({ outcome: Promise.reject(new Error('boom')), stillCurrent: false, digest: 'blake3:stale-fail' })
    expect(apply).not.toHaveBeenCalled()
  })

  it('an owned failure explains what could not be loaded', async () => {
    const apply = await run({ outcome: Promise.reject(new Error('boom')), stillCurrent: true, digest: 'blake3:own-fail' })
    expect(apply).toHaveBeenCalledWith('Metadata could not be loaded.', undefined)
  })

  it('mountAssetSources uses mount.kinds on ready mounts without per-mount probe requests', async () => {
    const { mountAssetSources } = await import('../src/asset-browser/mountAssetSource.js')
    const listMountEntries = vi.fn()
    const connection = {
      listMounts: vi.fn(),
      listMountEntries,
      principalGeneration: { get: () => 0, subscribe: () => () => {} },
    } as unknown as Parameters<typeof mountAssetSources>[0]
    const sources = await mountAssetSources(connection, 'media/image', [
      { id: 'imports', mode: 'readwrite', state: 'ready', entryCount: 4, kinds: ['media/image', 'document/text'] },
      { id: 'empty-dir', mode: 'read', state: 'ready', entryCount: 0, kinds: [] },
      { id: 'audio-only', mode: 'read', state: 'ready', entryCount: 2, kinds: ['media/audio'] },
      { id: 'checkpoints', mode: 'read', state: 'ready', kind: 'model/checkpoint', entryCount: 10, kinds: ['model/checkpoint'] },
    ])
    expect(sources.map((source) => source.id)).toEqual(['mount:imports'])
    expect(listMountEntries).not.toHaveBeenCalled()
  })

})
