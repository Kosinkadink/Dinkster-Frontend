import type { Diagnostic } from '@dinkster/core'

/** Occurrence compilation resolves these again as the output's source changes. */
export function isRepeatOutputTypeProblem(diagnostic: Diagnostic): boolean {
  return diagnostic.code === 'dinksterGraph.gatherNonConcrete' ||
    diagnostic.code === 'dinksterGraph.flattenNonConcrete' || diagnostic.code === 'dinksterGraph.lastNonConcrete'
}

/** The problems the canvas shows before a run that only a compile for the target engine finds. */
export function isAvailabilityProblem(diagnostic: Diagnostic): boolean {
  return diagnostic.code === 'dinksterGraph.residentProcessBoundary' ||
    diagnostic.code === 'dinksterGraph.crossMachineResidentBoundary' ||
    diagnostic.code === 'dinksterGraph.nodeUnavailable' ||
    isRepeatOutputTypeProblem(diagnostic)
}
