import type { Browser } from '@playwright/test'

type ProtocolMessage = {
  id?: number
  sessionId?: string
  method?: string
  params?: Record<string, unknown>
  error?: { code: number; message: string }
}
type ProtocolLogger = (direction: string, message: ProtocolMessage) => void
type ProtocolConnection = { _protocolLogger: ProtocolLogger }

const lifecycle = new Set([
  'Page.frameAttached',
  'Page.frameDetached',
  'Page.frameNavigated',
  'Page.frameRequestedNavigation',
  'Page.navigatedWithinDocument',
  'Runtime.executionContextCreated',
  'Runtime.executionContextDestroyed',
  'Runtime.executionContextsCleared',
  'Target.attachedToTarget',
  'Target.detachedFromTarget',
  'Target.targetCreated',
  'Target.targetInfoChanged',
  'Target.targetDestroyed',
  'Target.targetCrashed',
  'Inspector.targetCrashed',
  'Page.navigate',
  'Page.reload',
  'Page.close',
  'Target.closeTarget',
  'Browser.close',
])

// Keep identities and lifecycle reasons, never scripts, call arguments or results.
function metadata(params: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = {}
  for (const key of [
    'frameId',
    'parentFrameId',
    'targetId',
    'sessionId',
    'executionContextId',
    'executionContextUniqueId',
    'reason',
    'disposition',
    'url',
  ])
    if (key in params) data[key] = params[key]
  for (const key of ['frame', 'context', 'targetInfo']) {
    const nested = params[key] as Record<string, unknown> | undefined
    if (!nested) continue
    const identity: Record<string, unknown> = {}
    for (const field of [
      'id',
      'parentId',
      'loaderId',
      'uniqueId',
      'targetId',
      'type',
      'url',
      'origin',
    ])
      if (field in nested) identity[field] = nested[field]
    if (nested.auxData) identity.auxData = nested.auxData
    data[key] = identity
  }
  return data
}

export function captureProtocolDiagnostics(browser: Browser) {
  const events: unknown[] = new Array(512)
  const errors: unknown[] = []
  const pending = new Map<number, string>()
  let count = 0
  let connection: ProtocolConnection | undefined
  let original: ProtocolLogger | undefined
  let logger: ProtocolLogger | undefined
  let unavailable: string | undefined
  try {
    // Playwright's public error rewrites discard Chromium's original evaluation
    // error. Observe its existing transport instead of opening a CDP session.
    const client = browser as unknown as {
      _connection: {
        toImpl(browser: Browser): { _connection: ProtocolConnection }
      }
    }
    connection = client._connection.toImpl(browser)._connection
    original = connection._protocolLogger
    if (typeof original !== 'function') throw new Error('No protocol logger')
    const forward = original
    logger = (direction, message) => {
      forward(direction, message)
      try {
        const { id, method, sessionId, error } = message
        if (direction === 'send' && id !== undefined) {
          if (
            method === 'Runtime.evaluate' ||
            method === 'Runtime.callFunctionOn'
          ) {
            if (pending.size === 512)
              pending.delete(pending.keys().next().value!)
            pending.set(id, method)
          }
        } else if (id !== undefined) {
          const request = pending.get(id)
          pending.delete(id)
          if (error) {
            if (errors.length === 32) errors.shift()
            errors.push({
              time: Date.now(),
              id,
              sessionId,
              method: request,
              error,
            })
          }
        }
        if (method && lifecycle.has(method))
          events[count++ % events.length] = {
            time: Date.now(),
            direction,
            method,
            sessionId,
            ...metadata(message.params),
          }
      } catch {
        // Diagnostics must never change the browser command's outcome.
      }
    }
    connection._protocolLogger = logger
  } catch (error) {
    unavailable = String(error)
  }
  return () => {
    if (connection && original && connection._protocolLogger === logger)
      connection._protocolLogger = original
    const start = Math.max(0, count - events.length)
    return {
      unavailable,
      errors,
      droppedLifecycleEvents: start,
      events: Array.from(
        { length: Math.min(count, events.length) },
        (_, index) => events[(start + index) % events.length],
      ),
    }
  }
}
