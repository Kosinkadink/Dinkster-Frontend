import type { DinksterConnection } from '@dinkster/client'
import { ProductConfirmationDialog } from '@dinkster/ui'
import { useAppMessage } from './locale.js'
import RotateCw from 'lucide-solid/icons/rotate-cw'

export async function engineHasRunningOrQueuedWork(connection: DinksterConnection): Promise<boolean> {
  const { queue } = await connection.fetchMemoryStatus()
  return queue.running.length > 0 || queue.queued > 0
}

export function EngineRestartConfirmation(props: {
  readonly onCancel: () => void
  readonly onConfirm: () => void
  readonly pending?: boolean
}) {
  const message = useAppMessage()
  return <ProductConfirmationDialog title={message('storagePanel.restartTitle')}
    consequence={message('storagePanel.restartConsequence')} actionIcon={RotateCw} actionLabel={message('shell.engine.restart')} intent="neutral"
    pending={props.pending === true} onCancel={props.onCancel} onConfirm={props.onConfirm} />
}
