import { adjustmentNoticeStatus, type AdjustmentNoticeInput } from './adjustment-replay.js'
import { WorkflowWorkerReceiver, type WorkflowWorkerSnapshot } from './workflow-worker-snapshot.js'

const snapshots = new WorkflowWorkerReceiver()
self.onmessage = ({ data }: MessageEvent<{ id: number; cancel?: boolean } & WorkflowWorkerSnapshot<AdjustmentNoticeInput>>) => {
  if (data.cancel) return
  try {
    if (data.releaseLineage !== undefined) { snapshots.release(data.releaseLineage); return }
    const input = snapshots.receive(data)
    snapshots.activate(input)
    self.postMessage({ id: data.id, result: adjustmentNoticeStatus(input) })
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) })
  }
}
self.postMessage({ ready: true })
