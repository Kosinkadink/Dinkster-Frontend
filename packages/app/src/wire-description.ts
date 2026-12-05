import type { SceneLink } from '@dinkster/canvas'
import { t, typeExprFromTypeId, typeProblemWords, type TypeDisplayNames } from '@dinkster/core'

/** Count facts describe a value without changing its matching type. */
export function wireDescription(wire: Pick<SceneLink, 'typeName' | 'fromType' | 'listCount' | 'listCountFact'>, names?: TypeDisplayNames): string {
  const type = wire.typeName === undefined ? wire.fromType ?? { kind: 'wildcard' as const } : typeExprFromTypeId(wire.typeName)
  const resolved = type.kind === 'concrete' ? typeExprFromTypeId(type.name) : type
  if (resolved.kind !== 'list') return typeProblemWords(resolved, 'name', names)
  const fact = wire.listCountFact ?? (wire.listCount === undefined ? undefined : { kind: 'known' as const, count: wire.listCount })
  if (fact === undefined) return t('canvas.wire.countUnknown', { type: typeProblemWords(resolved, 'name', names) })
  const description = t('canvas.wire.count', { count: fact.count,
    type: typeProblemWords(resolved.element, fact.count === 1 ? 'name' : 'plural', names) })
  if (fact.kind === 'known') return description
  const sources = t(fact.sources.length > 1 ? 'canvas.wire.sources.both'
    : fact.sources.includes('asset') ? 'canvas.wire.sources.asset' : 'canvas.wire.sources.run')
  return t('canvas.wire.estimate', { description, sources })
}
