import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js'
import type { DinksterConnection, MountDescriptor } from '@dinkster/client'
import { createPageLoad } from '@dinkster/ui'
import { useSignal } from '../solid-adapter.js'
import { dataRead, watchData } from '../data-invalidation.js'
import { engineMountsListRead } from '../engine-reads.js'
import { assetKindMatches } from './helpers.js'
import { mountAssetSource } from './mountAssetSource.js'
import type { AssetSourceAdapter } from './types.js'

/** Wait for discovery to settle, or wake pending readers when their owner closes. */
export function createDiscoveryWaiter(settled: () => boolean) {
  let discoveryWaiters: (() => void)[] = []
  const wakeAll = () => {
    const waiters = discoveryWaiters
    discoveryWaiters = []
    for (const wake of waiters) wake()
  }
  createEffect(() => { if (settled()) wakeAll() })
  onCleanup(wakeAll)
  return (signal?: AbortSignal): Promise<void> => new Promise<void>((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return }
    const wake = () => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    const onAbort = () => {
      discoveryWaiters = discoveryWaiters.filter((entry) => entry !== wake)
      reject(signal!.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    discoveryWaiters.push(wake)
  })
}

export interface MountProbeFailure {
  readonly mountId: string
  readonly reason: unknown
}

function classifyMounts(
  mounts: readonly MountDescriptor[],
  kind: string | undefined,
): { readonly known: readonly MountDescriptor[]; readonly probing: readonly MountDescriptor[] } {
  const eligible = mounts
    .filter((mount) => mount.state === 'ready' || mount.state === 'scanning')
    .filter((mount) => kind?.startsWith('model/') === true || !mount.kind?.startsWith('model/'))
  if (kind === undefined) return { known: eligible, probing: [] }
  const known: MountDescriptor[] = []
  const probing: MountDescriptor[] = []
  for (const mount of eligible) {
    if (mount.kind !== undefined) {
      if (assetKindMatches(mount.kind, kind)) { known.push(mount); continue }
      if (!kind.startsWith('model/')) continue
    } else if (kind.startsWith('model/')) {
      continue
    }
    if (mount.state === 'ready') {
      if (mount.kinds !== undefined) {
        if (mount.kinds.some((entryKind) => assetKindMatches(entryKind, kind))) known.push(mount)
        continue
      }
      if (mount.entryCount === 0) continue
    }
    probing.push(mount)
  }
  return { known, probing }
}

/**
 * Publish known matching mounts as soon as mount discovery answers, then probe
 * any remaining generic or scanning mounts independently without holding back
 * already-known places or hiding probe failures.
 */
export function createAssetSourceDiscovery(
  connection: () => DinksterConnection,
  kind: () => string | undefined,
  enabled: () => boolean = () => true,
) {
  const page = createPageLoad<{
    readonly connection: DinksterConnection
    readonly wanted: string | undefined
    readonly mounts: readonly MountDescriptor[]
    readonly known: readonly MountDescriptor[]
    readonly probing: readonly MountDescriptor[]
  }>()
  const [probedIds, setProbedIds] = createSignal<ReadonlySet<string>>(new Set())
  const [pendingProbes, setPendingProbes] = createSignal<ReadonlySet<string>>(new Set())
  const [probeFailures, setProbeFailures] = createSignal<readonly MountProbeFailure[]>([])
  const [retryFailures, setRetryFailures] = createSignal<readonly MountProbeFailure[]>()
  let probeGeneration = 0
  let probeAbort: AbortController | undefined

  const startProbes = (
    owner: DinksterConnection,
    wanted: string | undefined,
    targets: readonly MountDescriptor[],
    reset: boolean,
  ) => {
    if (reset) {
      probeGeneration++
      probeAbort?.abort()
      probeAbort = undefined
      setProbedIds(new Set<string>())
      setProbeFailures([])
      setRetryFailures(undefined)
    }
    if (wanted === undefined || targets.length === 0) {
      if (reset) setPendingProbes(new Set<string>())
      return
    }
    const gen = probeGeneration
    const abort = probeAbort ?? (probeAbort = new AbortController())
    setPendingProbes((current) => {
      const next = new Set(current)
      for (const mount of targets) next.add(mount.id)
      return next
    })
    for (const mount of targets) {
      void owner.listMountEntries(mount.id, { path: '', recursive: true, limit: 1, kind: wanted, signal: abort.signal })
        .then((result) => {
          if (gen !== probeGeneration || abort.signal.aborted) return
          setProbeFailures((current) => current.filter((failure) => failure.mountId !== mount.id))
          if (result.entries.length > 0) {
            setProbedIds((current) => new Set(current).add(mount.id))
          }
        })
        .catch((reason) => {
          if (gen !== probeGeneration || abort.signal.aborted) return
          setProbeFailures((current) => [...current.filter((entry) => entry.mountId !== mount.id), { mountId: mount.id, reason }])
        })
        .finally(() => {
          if (gen !== probeGeneration) return
          setPendingProbes((current) => {
            const next = new Set(current)
            next.delete(mount.id)
            return next
          })
          if (pendingProbes().size === 0) setRetryFailures(undefined)
        })
    }
  }

  onCleanup(() => {
    probeGeneration++
    probeAbort?.abort()
  })

  const sourcesRead = (owner: DinksterConnection, wanted: string | undefined) =>
    dataRead(owner, 'asset-sources', [owner.principalGeneration.get(), wanted], async () => {
      const mounts = await engineMountsListRead(owner)()
      const { known, probing } = classifyMounts(mounts, wanted)
      return { connection: owner, wanted, mounts, known, probing }
    }, { live: false })

  const load = async () => {
    if (!enabled()) return
    const owner = connection()
    const wanted = kind()
    await page.load(sourcesRead(owner, wanted))
    const value = page.value()
    if (value && value.connection === owner && value.wanted === wanted && !page.error()) {
      startProbes(owner, wanted, value.probing, true)
    }
  }

  const retryProbes = () => {
    const value = page.value()
    const failed = probeFailures()
    if (!value || failed.length === 0 || pendingProbes().size > 0) return
    const failedIds = new Set(failed.map((entry) => entry.mountId))
    const targets = value.probing.filter((mount) => failedIds.has(mount.id))
    if (targets.length === 0) return
    setRetryFailures(failed)
    startProbes(value.connection, value.wanted, targets, false)
  }

  createEffect(() => {
    if (!enabled()) return
    const owner = connection()
    useSignal(owner.principalGeneration)()
    onCleanup(watchData(sourcesRead(owner, kind()), () => { void load() }))
    untrack(() => { void load() })
  })

  const sources = createMemo((): readonly AssetSourceAdapter[] | undefined => {
    const value = page.value()
    if (value === undefined) return undefined
    const knownIds = new Set(value.known.map((mount) => mount.id))
    const verified = probedIds()
    return value.mounts
      .filter((mount) => knownIds.has(mount.id) || verified.has(mount.id))
      .map((mount) => mountAssetSource(value.connection, mount.id,
        mount.name === undefined ? {} : { names: { [mount.id]: mount.name } }))
  })

  const probing = () => pendingProbes().size > 0
  return {
    page,
    load,
    sources,
    mounts: () => page.value()?.mounts ?? [],
    probing,
    probeFailures: () => retryFailures() ?? probeFailures(),
    retryProbes,
  }
}
