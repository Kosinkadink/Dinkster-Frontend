import { workflowDependencies, type WorkflowDependenciesInput } from './workflow-asset-locations.js'
import { WorkflowWorkerReceiver, type WorkflowWorkerSnapshot } from './workflow-worker-snapshot.js'

const snapshots = new WorkflowWorkerReceiver()
self.onmessage = ({ data }: MessageEvent<{ id: number; cancel?: boolean } & WorkflowWorkerSnapshot<WorkflowDependenciesInput>>) => {
  try {
    if (data.releaseLineage !== undefined) { snapshots.release(data.releaseLineage); return }
    if (data.cancel) return
    const input = snapshots.receive(data)
    snapshots.activate(input)
    self.postMessage({ id: data.id, result: workflowDependencies(input) })
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) })
  }
}
self.postMessage({ ready: true })
