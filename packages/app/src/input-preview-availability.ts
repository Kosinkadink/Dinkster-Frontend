import { classifyLibraryChange, type DinksterConnection } from '@dinkster/client'
import { watchMountChanges } from './data-invalidation.js'
import type { createPreviewLoader } from './node-previews.js'

/** Keep view subscriptions out of the preview code shared with workflow workers. */
export function watchInputPreviewAvailability(loader: ReturnType<typeof createPreviewLoader>, connection: DinksterConnection): () => void {
  let controller = new AbortController()
  const retry = (): void => {
    if (connection.status.get() !== 'connected') return
    void loader.retryAvailableInputs(async (digests, signal) => {
      const answers = await connection.checkAssetAvailability(digests, { scope: 'local', signal })
      return answers.filter((answer) => answer.status === 'available').map((answer) => answer.digest)
    }, controller.signal)
  }
  const changedScope = (): void => {
    controller.abort()
    controller = new AbortController()
    retry()
  }
  const stop = [
    watchMountChanges(connection, changedScope, retry),
    connection.onLibraryChanged((kinds) => { if (classifyLibraryChange(kinds) === 'additions') retry() }),
    connection.status.subscribe(changedScope),
    connection.principalGeneration.subscribe(changedScope),
  ]
  retry()
  return () => {
    controller.abort()
    stop.forEach((dispose) => dispose())
  }
}
