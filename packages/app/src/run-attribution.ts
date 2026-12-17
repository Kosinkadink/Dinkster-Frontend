import type { PrincipalSummary } from '@dinkster/client'
import type { MessageParams } from '@dinkster/core'

export interface RunAttribution {
  readonly principalId?: string | undefined
  readonly kind?: 'human' | 'agent' | undefined
}

export function runAttributionLabel(
  attribution: RunAttribution,
  principals: readonly PrincipalSummary[],
  message: (key: string, params?: MessageParams) => string,
): string | undefined {
  if (
    attribution.kind !== 'agent' &&
    (attribution.principalId === undefined ||
      attribution.principalId === 'local')
  )
    return undefined
  const principal = principals.find(
    (candidate) => candidate.principalId === attribution.principalId,
  )
  const agent = attribution.kind === 'agent' || principal?.kind === 'agent'
  const name =
    principal?.displayName ||
    (agent && principal?.local
      ? message('agentPermissions.builtInAgent')
      : !agent && principal
        ? principal.principalId
        : message(agent ? 'runs.unknownAgent' : 'runs.unknownPerson'))
  const owner = agent
    ? principals.find(
        (candidate) =>
          candidate.kind === 'human' &&
          candidate.principalId === principal?.ownerId,
      )
    : undefined
  return message('runs.queuedBy', {
    name:
      owner === undefined
        ? name
        : message('runs.agentWithOwner', {
            name,
            owner: owner.displayName || owner.principalId,
          }),
  })
}
