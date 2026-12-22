import type { FileFactName } from '@dinkster/core'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function fileFactAnswer(digest: string, payload: unknown) {
  if (payload === undefined) throw new Error('The engine could not read this file.')
  const invalid = () => new Error('The engine returned invalid file facts.')
  if (!record(payload) || payload.digest !== digest || !record(payload.metadata)) throw invalid()
  const source = payload.metadata
  const raw = source.facts
  const facts: Partial<Record<FileFactName, number>> = {}
  if (raw !== undefined) {
    if (!record(raw)) throw invalid()
    for (const key of ['width', 'height', 'frames', 'fps', 'duration', 'tickRate', 'startTime', 'unevenFrames', 'nativeClock'] as const) {
      const value = raw[key]
      if (value === undefined) continue
      if (typeof value !== 'number' || !Number.isFinite(value) || (value < 0 && key !== 'startTime') ||
          (['width', 'height', 'frames', 'unevenFrames'].includes(key) && !Number.isSafeInteger(value))) throw invalid()
      facts[key] = value
    }
  }
  if (source.factsError !== undefined && typeof source.factsError !== 'string') throw invalid()
  return { source, facts }
}
