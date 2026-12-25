import type { Diagnostic } from '@dinkster/core'

/** Occurrence compilation resolves these again as Repeat wiring changes. */
export function isLiveRegionProblem(diagnostic: Diagnostic): boolean {
  return diagnostic.code === 'dinksterGraph.gatherNonConcrete' ||
    diagnostic.code === 'dinksterGraph.flattenNonConcrete' || diagnostic.code === 'dinksterGraph.lastNonConcrete' ||
    diagnostic.code === 'compile.input.missing' && diagnostic.data?.['carriedStart'] === true
}

/** The problems the canvas shows before a run that only a compile for the target engine finds. */
export function isAvailabilityProblem(diagnostic: Diagnostic): boolean {
  return diagnostic.code === 'dinksterGraph.residentProcessBoundary' ||
    diagnostic.code === 'dinksterGraph.crossMachineResidentBoundary' ||
    diagnostic.code === 'dinksterGraph.nodeUnavailable' ||
    isLiveRegionProblem(diagnostic)
}
