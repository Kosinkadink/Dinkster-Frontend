import type { DinksterConnection, MountDescriptor, MountEntry } from '@dinkster/client'
import type { CollectionPageRequest } from '@dinkster/core'
import { dataRevision } from '../data-invalidation.js'
import type { AssetBrowserItem, AssetSourceAdapter } from './types.js'
import { assetKindMatches, committableAssetRef, isCompatible, pickerScope } from './helpers.js'

export function normalizeMountEntry(adapterId: string, label: string, entry: MountEntry): AssetBrowserItem {
  return {
    id: `${adapterId}:${entry.virtualPath}`, name: entry.name, digest: entry.digest, size: entry.size,
    mediaType: entry.mediaType, ...(entry.kind ? { kind: entry.kind } : {}), virtualPath: entry.virtualPath,
    ...(entry.modifiedAt !== undefined ? { modifiedAt: entry.modifiedAt } : {}),
    source: { id: adapterId, label, path: entry.virtualPath }, rawRef: entry,
  }
}

/**
 * `folders` asks every first page for folder rows, including recursive
 * pages and searches; a search then names the folders whose own name
 * matches. Without it only a shallow page that is not a search has them.
 */
export function mountAssetSource(connection: DinksterConnection, mount: string | readonly string[], opts: { readonly folders?: boolean; readonly names?: Readonly<Record<string, string>>; readonly excludeModels?: boolean } = {}): AssetSourceAdapter {
  const mountId = typeof mount === 'string' ? mount : undefined
  const mountIds = typeof mount === 'string' ? undefined : [...mount]
  const id = mountId === undefined ? 'all-mounts' : `mount:${mountId}`
  const label = mountId === undefined ? 'All mounts' : opts.names?.[mountId] ?? mountId
  return {
    id, label, sourceLabel: label,
    readIdentity: () => ({ owner: connection, key: JSON.stringify([
      connection.principalGeneration.get(), mountId, mountIds, opts.folders, opts.names, opts.excludeModels,
    ]) }),
    readRevision: dataRevision(connection, 'mount-entries'),
    capabilities: { folders: mountId !== undefined, query: true, kindFilter: true, thumbnails: true, actions: false },
    async page(req) {
      const folder = req.folder ?? ''
      const searching = req.query.trim() !== ''
      const page = await connection.listMountEntries(mountId, {
        ...(mountIds !== undefined ? { mountIds } : {}),
        ...(searching ? { q: req.query } : {}),
        path: folder,
        recursive: req.recursive ?? (mountId === undefined || searching),
        ...(req.sort !== undefined ? { sort: req.sort } : {}),
        ...(req.cursor ? { cursor: req.cursor } : {}),
        limit: req.limit,
        ...(req.kind ? { kind: req.kind } : {}),
        ...(req.accept ? { accept: req.accept } : {}),
        ...(opts.excludeModels === true ? { excludeModels: true } : {}),
        ...(opts.folders === true ? { folders: true } : {}),
        ...(req.signal !== undefined ? { signal: req.signal } : {}),
      })
      const items = page.entries.map((entry) => {
        const root = mountId ?? entry.virtualPath.split('/')[1]!
        const item = normalizeMountEntry(`mount:${root}`, opts.names?.[root] ?? root, entry)
        return mountId === undefined ? { ...item, allMounts: true } : item
      })
      const folders = searching && opts.folders !== true ? undefined : page.folders?.map((name): AssetBrowserItem => {
        const virtualPath = folder === '' ? name : `${folder}/${name}`
        const childCount = page.folderCounts?.[name]
        return { id: `${id}:${virtualPath}`, name: name.slice(name.lastIndexOf('/') + 1), folder: true, virtualPath,
          ...(typeof childCount === 'number' ? { childCount } : {}), source: { id, label, path: virtualPath } }
      })
      return { items, ...(folders !== undefined ? { folders } : {}), ...(page.cursor ? { cursor: page.cursor } : {}), ...(page.total !== undefined ? { total: page.total } : {}) }
    },
    loadMetadata: (item) => item.digest ? connection.fetchAssetMetadata(item.digest) : Promise.resolve(undefined),
  }
}

export async function mountAssetSources(
  connection: DinksterConnection,
  kind?: string,
  discoveredMounts?: readonly MountDescriptor[],
): Promise<readonly AssetSourceAdapter[]> {
  // Every decoded mount mode ('read' | 'readwrite') is browsable; the
  // decoder owns the vocabulary. A scan does not invalidate entries that
  // have already reached the live catalog.
  const mounts = (discoveredMounts ?? await connection.listMounts())
    .filter((mount) => mount.state === 'ready' || mount.state === 'scanning')
    .filter((mount) => kind?.startsWith('model/') === true || !mount.kind?.startsWith('model/'))
  const names = Object.fromEntries(mounts.flatMap((mount) => mount.name === undefined ? [] : [[mount.id, mount.name]]))
  if (kind === undefined) return mounts.map((mount) => mountAssetSource(connection, mount.id, { names }))
  const scoped = await Promise.all(mounts.map(async (mount) => {
    if (mount.kind !== undefined) {
      if (assetKindMatches(mount.kind, kind)) return mount
      if (!kind.startsWith('model/')) return undefined
      // A file in this typed model folder can take another typed folder's
      // canonical kind when it is the same file, so this mount is checked.
    } else if (kind.startsWith('model/')) {
      // A plain mount is not a model location: its model files are never a
      // model picker's choices, even with a kind read from a folder name.
      return undefined
    }
    if (mount.state === 'ready') {
      if (mount.kinds !== undefined) {
        return mount.kinds.some((entryKind) => assetKindMatches(entryKind, kind)) ? mount : undefined
      }
      if (mount.entryCount === 0) return undefined
    }
    // Scanning mounts or older backends without mount.kinds prove matching entries.
    // One failed probe hides only that unproven source; it must not suppress
    // independently matching typed mounts.
    const page = await connection.listMountEntries(mount.id, { path: '', recursive: true, limit: 1, kind }).catch(() => undefined)
    return page !== undefined && page.entries.length > 0 ? mount : undefined
  }))
  return scoped.flatMap((mount) => mount === undefined ? [] : [mountAssetSource(connection, mount.id, { names })])
}

/** The first pickable file in the field's all-places quick list order. */
export async function firstAssetFile(connection: DinksterConnection, accept: readonly string[],
  kind: string | undefined, sort: CollectionPageRequest['sort']) {
  const scope = pickerScope(kind, accept)
  const sources = await mountAssetSources(connection, scope.kind)
  if (sources.length === 0) return undefined
  const all = mountAssetSource(connection, sources.map((source) => source.id.slice('mount:'.length)))
  let cursor: string | undefined
  do {
    const page = await all.page({ query: '', recursive: true, limit: 24,
      ...scope, ...(sort === undefined ? {} : { sort }),
      ...(cursor === undefined ? {} : { cursor }) })
    for (const item of page.items) {
      if (!isCompatible(item, accept, kind)) continue
      const ref = committableAssetRef(item)
      if (ref !== undefined) return ref
    }
    cursor = page.cursor
  } while (cursor !== undefined)
  return undefined
}
