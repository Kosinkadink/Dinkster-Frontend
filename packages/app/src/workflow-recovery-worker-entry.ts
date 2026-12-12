import { runRecoveryOperation, type RecoveryOperation } from './workflow-recovery-database.js'

let pending: Promise<unknown> = Promise.resolve()
let changes: BroadcastChannel | undefined
const worker = self as unknown as {
  onconnect: ((event: { readonly ports: readonly MessagePort[] }) => void) | null
}

worker.onconnect = (event) => {
  const port = event.ports[0]
  if (port === undefined) return
  const reply = (value: unknown): void => {
    try { port.postMessage(value) } catch { /* A departing page does not cancel admission. */ }
  }
  port.addEventListener('message', (event: MessageEvent<{
    readonly id: number; readonly scope: string; readonly operation: RecoveryOperation
  }>) => {
    const { id, scope, operation } = event.data
    changes ??= new BroadcastChannel(`dinkster-recovery:${scope}`)
    pending = pending.catch(() => undefined).then(async () => {
      const value = await runRecoveryOperation(scope, operation)
      if (operation.kind === 'write' &&
        (operation.key.includes('TabsCandidate.') || operation.key.includes('TabsDocumentCandidate.'))) {
        try { changes!.postMessage(operation.key) } catch { /* Notification failure cannot undo a durable write. */ }
      }
      reply({ id, value })
    }).catch((error: unknown) => {
      reply({ id, error: error instanceof Error ? error.message : String(error) })
    })
  })
  port.start()
}
