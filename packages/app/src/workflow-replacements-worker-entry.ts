import { workflowReplacements, type WorkflowReplacementsInput } from './workflow-replacements.js'
import { WorkflowWorkerReceiver, type WorkflowWorkerSnapshot } from './workflow-worker-snapshot.js'

const snapshots = new WorkflowWorkerReceiver()
self.onmessage = ({ data }: MessageEvent<{ id: number; cancel?: boolean } & WorkflowWorkerSnapshot<WorkflowReplacementsInput>>) => {
  if (data.cancel) return
  try {
    if (data.releaseLineage !== undefined) { snapshots.release(data.releaseLineage); return }
    const input = snapshots.receive(data)
    snapshots.activate(input)
    self.postMessage({ id: data.id, result: workflowReplacements(input) })
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) })
  }
}
self.postMessage({ ready: true })
