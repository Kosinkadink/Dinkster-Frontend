import { workflowReplacements, type WorkflowReplacementsInput } from './workflow-replacements.js'
import { WorkflowWorkerReceiver, type WorkflowWorkerSnapshot } from './workflow-worker-snapshot.js'

const snapshots = new WorkflowWorkerReceiver()
self.onmessage = ({ data }: MessageEvent<{ id: number; cancel?: boolean } & WorkflowWorkerSnapshot<WorkflowReplacementsInput>>) => {
  if (data.cancel) return
  try {
    self.postMessage({ id: data.id, result: workflowReplacements(snapshots.receive(data)) })
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) })
  }
}
