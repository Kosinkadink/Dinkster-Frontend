import { createSignal, type Diagnostic } from "@dinkster/core"
import { isRepeatOutputTypeProblem } from "./problem-display.js"
import type { OwnedDiagnostic, ProblemOwner } from "./app-state-navigation.js"

export const sameProblemIdentity = (a: OwnedDiagnostic, b: OwnedDiagnostic): boolean =>
  a.owner === b.owner &&
  a.origin === b.origin &&
  a.code === b.code &&
  a.message === b.message;

/**
 * Report-ingress dedupe only: gesture refusals repeat the identical
 * {owner, origin, code, message} tuple on every attempt and must keep one
 * live row. Replacement batches (compile/submit) bypass this because
 * identical tuples there can carry distinct anchors that each need their
 * own activatable entry.
 */
export const dedupedReportDiagnostics = (
  owner: ProblemOwner,
  diagnostics: readonly Diagnostic[],
): readonly OwnedDiagnostic[] => {
  const entries: OwnedDiagnostic[] = [];
  for (const diagnostic of diagnostics) {
    const entry: OwnedDiagnostic = { ...diagnostic, owner };
    if (!entries.some((candidate) => sameProblemIdentity(candidate, entry)))
      entries.push(entry);
  }
  return entries;
};

/** The Problems log: every owner's entries as one signal, and the ways to change them. */
export function createProblemsStore() {
  const problems = createSignal<readonly OwnedDiagnostic[]>([]);
  return Object.assign(problems, {
    /**
     * Append diagnostics to the Problems log under a tab id or app-scoped
     * symbol owner. See visibleProblems.
     */
    report(owner: ProblemOwner, diags: readonly Diagnostic[]): void {
      if (diags.length === 0) return;
      problems.update((problems) => {
        // These failures belong to the live occurrence check, not the Run log.
        const additions = dedupedReportDiagnostics(
          owner,
          diags.filter((diagnostic) => !isRepeatOutputTypeProblem(diagnostic)),
        ).filter(
          (entry) =>
            !problems.some((candidate) => sameProblemIdentity(candidate, entry)),
        );
        return additions.length === 0 ? problems : [...problems, ...additions];
      });
    },

    clear(owner: ProblemOwner): void {
      problems.update((problems) =>
        problems.filter((problem) => problem.owner !== owner),
      );
    },

    /**
     * Drop the problems `keep` refuses. The list stays the same object when none is dropped: every save marks its tab
     * clean, and a new list each time made everything that reads problems work them out again over every node.
     */
    keep(
      keep: (problem: ReturnType<typeof problems.get>[number]) => boolean,
    ): void {
      problems.update((problems) =>
        problems.every(keep) ? problems : problems.filter(keep),
      );
    },

    /** Drop an owner's Problems entries (tab close/replace). */
    drop(owner: ProblemOwner): void {
      if (!problems.get().some((d) => d.owner === owner)) return;
      problems.update((p) => p.filter((d) => d.owner !== owner));
    },
  });
}

export type ProblemsStore = ReturnType<typeof createProblemsStore>;
