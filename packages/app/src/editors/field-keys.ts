import { matchesCommandKey } from '../settings.js'

/** A compound field can keep native Tab order while a canvas row moves through painted inputs. */
export function fieldKeys(app: Parameters<typeof matchesCommandKey>[0], actions: {
  commit: () => Promise<boolean>
  cancel: () => void
  queue: () => void
  complete?: (event: KeyboardEvent) => boolean
  move?: (direction: -1 | 1) => void
}) {
  return (event: KeyboardEvent): boolean => {
    if (event.isComposing) return false
    const queue = matchesCommandKey(app, event, 'workflow.queue', true)
    if (!queue && actions.complete?.(event)) return true
    if (!queue && event.key !== 'Enter' && event.key !== 'Escape' && !(event.key === 'Tab' && actions.move)) return false
    event.preventDefault()
    if (!queue && event.key === 'Escape') actions.cancel()
    else void actions.commit().then((stored) => {
      if (!stored) return
      if (queue) actions.queue()
      else if (event.key === 'Tab') actions.move?.(event.shiftKey ? -1 : 1)
    })
    return true
  }
}
