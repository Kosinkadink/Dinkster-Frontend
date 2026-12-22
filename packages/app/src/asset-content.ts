import type { DinksterConnection, FetchLike } from '@dinkster/client'

export interface AssetView {
  readonly key: string
  readonly url: string
  readonly transport: FetchLike | undefined
  readonly signal: AbortSignal
  current(): boolean
  blob(signal?: AbortSignal, rendition?: 'bytes' | 'thumbnail'): Promise<Blob | undefined>
  bytes(signal?: AbortSignal): Promise<ArrayBuffer | undefined>
}

const views = new WeakMap<AbortSignal, AssetView>()

export async function savedAssetViews(connection: DinksterConnection, digests: readonly string[]) {
  const signal = connection.assetAuthority.principalSignal
  const candidates = new Map(digests.map(digest => [digest, assetView(connection, digest)]))
  const allowed = await connection.assetAuthority.checkSaved([...candidates.keys()]).catch(() => undefined)
  if (!allowed || signal.aborted) return
  return new Map([...allowed].map(digest => [digest, candidates.get(digest)]))
}

/** Media-specific keys add only edits and rendition to this content identity. */
export function assetView(connection: DinksterConnection, digest: string): AssetView | undefined {
  if (!digest) return
  const grant = connection.assetAuthority.observe(digest).get()
  if (!grant) return
  const signal = grant.controller.signal
  if (signal.aborted) return
  const previous = views.get(signal)
  if (previous) return previous
  const lifetime = (reader?: AbortSignal | null) => reader ? AbortSignal.any([reader, signal]) : signal
  const transport = connection.assetTransport
  const view: AssetView = {
    key: grant.key, url: connection.assetUrl(digest), signal,
    current: () => !signal.aborted,
    transport: transport && (async (url, init) => {
      signal.throwIfAborted()
      const result = await transport(url, { ...init, signal: lifetime(init?.signal) })
      signal.throwIfAborted()
      return result
    }),
    blob: (reader, rendition) => connection.fetchAssetBlob(digest, lifetime(reader), rendition),
    bytes: async reader => {
      const result = await connection.fetchAssetBytes(digest, lifetime(reader))
      signal.throwIfAborted()
      return result
    },
  }
  views.set(signal, view)
  return view
}

const owners = new WeakMap<DinksterConnection, number>()
let nextOwner = 0

export function mediaOwner(connection: DinksterConnection): string {
  if (!owners.has(connection)) owners.set(connection, ++nextOwner)
  return `${owners.get(connection)}:${connection.principalGeneration.get()}`
}
