import { createEffect, createSignal, onCleanup } from 'solid-js'
import { createPageLoad } from '@dinkster/ui'
import {
  fetchSupervisorActiveSetupJob,
  RequestFailure,
  supervisorApi,
} from '@dinkster/client'
import { t } from '@dinkster/core'
import { failureMessage, pageLoadFailure } from './request-failure.js'

export interface SetupProblem {
  readonly code: string
  readonly message: string
  readonly detail?: string
}

export interface UnusableGraphicsCard {
  readonly id: string
  readonly name: string | null
  readonly vendor: 'nvidia' | 'amd' | 'intel' | null
  readonly reason: 'driver-too-old' | 'card-too-old' | 'detection-tool-missing' | 'detection-tool-failed' | 'no-published-build'
  readonly minimumDriver?: string
  readonly driver?: string | null
  readonly driverSource?: 'kernel' | 'module'
  readonly tool?: string
}

export interface SetupPlan {
  readonly id: string
  readonly root: string
  readonly channel: 'nightly' | 'stable'
  readonly variant: string | null
  readonly buildLabel: string | null
  readonly buildReason: string | null
  readonly engineRelease: string | null
  readonly baseId: string | null
  readonly buildDetails?: {
    readonly python: string
    readonly pytorch: string
    readonly graphicsLibrary: { readonly name: string; readonly version: string } | null
    readonly dinkster: string
  } | null
  readonly detectedCards: readonly {
    readonly id: string
    readonly name: string
    readonly vendor?: 'nvidia' | 'amd' | 'intel'
    readonly driver: string | null
    readonly driverSource?: 'kernel' | 'module'
    readonly driverChecked?: boolean
    readonly computeCapability: string | null
    readonly memoryMiB: number | null
  }[] | null
  readonly unusableCards?: readonly UnusableGraphicsCard[]
  readonly system?: 'windows' | 'linux' | 'macos' | null
  readonly graphicsVendor?: 'nvidia' | 'amd' | 'intel' | null
  readonly choices: readonly {
    readonly variant: string
    readonly label: string
    readonly reason: string
    readonly vendor?: 'nvidia' | 'amd' | 'intel' | null
    readonly gpus?: readonly string[]
  }[] | null
  readonly gpus: readonly string[]
  readonly downloadBytes: number | null
  readonly downloadEstimate?: { readonly kind: 'upper-bound'; readonly bytes: number; readonly reason: string } | null
  readonly runtimeDownloadBytes: number | null
  readonly freeBytes: number
  readonly refusal: SetupProblem | null
}

export interface SetupJob {
  readonly id: string
  readonly root: string
  readonly operation?: 'setup' | 'update' | 'restore' | 'check' | 'repair' | 'cleanup' | 'move' | 'development' | 'remove'
  readonly channel: 'nightly' | 'stable'
  readonly variant: string
  readonly state: 'running' | 'cancelling' | 'completed' | 'cancelled' | 'failed'
  readonly progress: null | {
    readonly stage: string
    readonly completed: number
    readonly total: number | null
    readonly unit: 'bytes' | 'items'
  }
  readonly error: SetupProblem | null
  readonly installation: null | { readonly root: string; readonly engine: 'main' }
  readonly result?: { readonly status: string }
}

export interface SetupQuery {
  readonly root?: string
  readonly channel?: 'nightly' | 'stable'
  readonly variant?: string
}

class SetupRequestError extends RequestFailure {
  constructor(override readonly code: string, failure: RequestFailure) {
    super(failure.method, failure.path, failure.status, failure.serverMessage, undefined, code)
  }
}

const problem = (error: unknown): SetupProblem => {
  const cause = error instanceof Error && error.cause instanceof SetupRequestError ? error.cause : error
  return {
    code: cause instanceof SetupRequestError ? cause.code : 'connection-failed',
    message: cause instanceof SetupRequestError && cause.status === 400 && cause.code === 'invalid-root'
      ? t('setup.invalidRoot') : failureMessage(cause),
  }
}

export const setupJobActive = (job: SetupJob | null | undefined): boolean =>
  job?.state === 'running' || job?.state === 'cancelling'

/** Registration can precede completion; a listed installation may still be setting up. */
export async function setupInProgress(): Promise<boolean> {
  const job = await fetchSupervisorActiveSetupJob<SetupJob>()
  return Boolean(job && (!job.operation || job.operation === 'setup') && setupJobActive(job))
}

/** The same process-owned job is discovered by either first-run screen. */
export function createSetupController(options: {
  readonly onInstallation?: (installation: NonNullable<SetupJob['installation']>) => void
  readonly onLostJob?: () => void
} = {}) {
  const page = createPageLoad<SetupPlan>()
  type Location = Pick<SetupPlan, 'root' | 'channel'>
  type Build = Omit<SetupPlan, 'id'>
  const [location, setLocation] = createSignal<Location>()
  const [preview, setPreview] = createSignal<Build>()
  const plan = () => page.value() ?? preview()
  let staged = false
  let planningRequest: AbortController | undefined
  const [activeJob, setJob] = createSignal<SetupJob | null>(null)
  const job = () => {
    const current = activeJob()
    return current?.operation && current.operation !== 'setup' ? null : current
  }
  const planning = page.pending
  const [changing, setChanging] = createSignal(false)
  const [requestError, setError] = createSignal<SetupProblem>()
  const error = () => requestError() ?? (page.error() ? problem(page.error()) : undefined)
  let query: SetupQuery = {}
  let generation = 0
  let disposed = false
  const requests = new Set<AbortController>()
  const completed = new Set<string>()

  const setup = supervisorApi('').setup

  async function request<T>(send: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const abort = new AbortController()
    requests.add(abort)
    try {
      return await send(abort.signal)
    } catch (failure) {
      if (failure instanceof RequestFailure && failure.status !== undefined)
        throw new SetupRequestError(failure.code ?? 'connection-failed', failure)
      throw failure
    } finally {
      requests.delete(abort)
    }
  }

  async function readPlan(next: SetupQuery = query): Promise<SetupPlan> {
    query = next
    const current = ++generation
    planningRequest?.abort()
    const controller = new AbortController()
    planningRequest = controller
    setPreview(undefined)
    setError(undefined)
    const params: Record<string, string> = {}
    if (next.root !== undefined) params['root'] = next.root
    if (next.channel !== undefined) params['channel'] = next.channel
    if (next.variant !== undefined) params['variant'] = next.variant
    try {
      type Review = { plan: SetupPlan; activeJob: SetupJob | null }
      const read = <T,>(args: Record<string, string>, timeout: number) => request(async (signal) => {
        const timer = setTimeout(() => controller.abort(), timeout)
        try {
          const result = await setup.planSetup<T>(args, { signal: AbortSignal.any([signal, controller.signal]) })
          controller.signal.throwIfAborted()
          return result
        } finally {
          clearTimeout(timer)
        }
      })
      if (next.root === undefined && !next.variant) {
        // Older Home versions reject unknown parameters or return the full plan.
        const first = await read<Review | { location: Location; activeJob: SetupJob | null }>({ ...params, stage: 'location' }, 5000)
          .catch((error) => {
            if (error instanceof SetupRequestError && error.status === 400) return undefined
            throw error
          })
        if (disposed || current !== generation) throw new DOMException('Aborted', 'AbortError')
        if (first) {
          setJob(first.activeJob)
          if ('plan' in first) return first.plan
          staged = true
          setLocation(first.location)
          query = first.location
          Object.assign(params, first.location)
        }
      } else if (next.root && staged) setLocation({ root: next.root, channel: next.channel ?? 'stable' })
      if (staged) {
        const result = await read<Review | { preview: string; build: Build; activeJob: SetupJob | null }>({ ...params, stage: 'build' }, 17000)
        if (disposed || current !== generation) throw new DOMException('Aborted', 'AbortError')
        setJob(result.activeJob)
        if ('plan' in result) return result.plan
        setPreview(result.build)
        params['preview'] = result.preview
      }
      const result = await read<Review>(params, staged ? 17000 : 35000)
      if (!disposed && current === generation) setJob(result.activeJob)
      return result.plan
    } catch (cause) {
      const failure = pageLoadFailure(cause, t('setup.loadFailed'))
      failure.cause = cause
      if (cause instanceof SetupRequestError && cause.status === 400)
        failure.message = cause.code === 'invalid-root' ? problem(cause).message : failureMessage(cause, t('setup.loadFailed'))
      throw failure
    }
  }

  const refresh = (next: SetupQuery = query) => page.load(() => readPlan(next), { retainValue: !staged })

  const canStart = () => !page.error() && !planning() && !changing() && !setupJobActive(activeJob()) &&
    job()?.state !== 'completed' && page.value()?.variant != null && page.value()?.refusal === null

  async function start(): Promise<void> {
    if (!canStart()) return
    setChanging(true)
    setError(undefined)
    try {
      const planId = page.value()!.id
      const result = await request((signal) => setup.startSetup<SetupJob>(planId, { signal }))
      if (!disposed) setJob(result)
    } catch (failure) {
      // A lost reply may hide a successful start. Discover it; never repeat POST.
      if (!disposed) {
        await refresh()
        if (!disposed) setError(problem(failure))
      }
    } finally {
      if (!disposed) setChanging(false)
    }
  }

  async function cancel(): Promise<void> {
    const current = job()
    if (!current || !setupJobActive(current) || current.state === 'cancelling' || changing()) return
    setChanging(true)
    setError(undefined)
    try {
      const result = await request((signal) => setup.cancelSetupJob<SetupJob>(current.id, { signal }))
      if (!disposed) setJob(result)
    } catch (failure) {
      if (!disposed) setError(problem(failure))
    } finally {
      if (!disposed) setChanging(false)
    }
  }

  createEffect(() => {
    const current = activeJob()
    const ownJob = !current?.operation || current.operation === 'setup'
    if (ownJob && current?.state === 'completed' && current.installation && !completed.has(current.id)) {
      completed.add(current.id)
      options.onInstallation?.(current.installation)
    }
    if (!current || !setupJobActive(current) || changing() || planning()) return
    let stale = false
    const timer = setTimeout(() => {
      void request((signal) => setup.setupJob<SetupJob>(current.id, { signal })).then((result) => {
        if (!stale) setJob(result)
      }).catch((failure: unknown) => {
        if (stale) return
        if (ownJob) setError(problem(failure))
        if (failure instanceof SetupRequestError && failure.code === 'unknown-job') {
          setJob(null)
          if (ownJob) options.onLostJob?.()
          void refresh()
        } else {
          setJob({ ...current })
        }
      })
    }, 750)
    onCleanup(() => { stale = true; clearTimeout(timer) })
  })

  onCleanup(() => {
    disposed = true
    generation++
    planningRequest?.abort()
    for (const request of requests) request.abort()
  })
  void refresh()
  return { page, readPlan, plan, location, job, planning, changing, error, canStart, refresh, start, cancel }
}
