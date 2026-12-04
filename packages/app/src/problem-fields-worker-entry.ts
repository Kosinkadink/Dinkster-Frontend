import { problemFields, type ProblemFieldsInput } from './problem-fields.js'
import { WorkflowWorkerReceiver, type WorkflowWorkerSnapshot } from './workflow-worker-snapshot.js'

const snapshots = new WorkflowWorkerReceiver()
self.onmessage = ({ data }: MessageEvent<{ id: number; cancel?: boolean } & WorkflowWorkerSnapshot<ProblemFieldsInput>>) => {
  if (data.cancel) return
  try {
    self.postMessage({ id: data.id, result: problemFields(snapshots.receive(data)) })
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) })
  }
}
