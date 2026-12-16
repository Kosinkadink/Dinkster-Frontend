import { createSignal, type Diagnostic } from "@dinkster/core"
import { isRepeatOutputTypeProblem } from "./problem-display.js"
import type { OwnedDiagnostic, ProblemOwner } from "./app-state-navigation.js"

export const sameProblemIdentity = (a: OwnedDiagnostic, b: OwnedDiagnostic): boolean =>
  a.owner === b.owner &&
  a.origin === b.origin &&
  a.code === b.code &&
  (a.origin === 'action'
    ? a.data?.['actionScope'] === b.data?.['actionScope']
    : a.message === b.message);

/**
 * Report-ingress dedupe only: gesture refusals repeat the identical
 * {owner, origin, code, message} tuple on every attempt and must keep one
 * live row. Failed actions use their scope instead of the translated message.
 * Replacement batches (compile/submit) bypass this because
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
        const incoming = dedupedReportDiagnostics(
          owner,
          diags.filter((diagnostic) => !isRepeatOutputTypeProblem(diagnostic)),
        );
        const kept = problems.filter((entry) => entry.origin !== 'action' ||
          !incoming.some((candidate) => sameProblemIdentity(candidate, entry)));
        const additions = incoming.filter(
          (entry) =>
            !kept.some((candidate) => sameProblemIdentity(candidate, entry)),
        );
        return additions.length === 0 ? problems : [...kept, ...additions];
      });
    },

    /**
     * Drop an owner's Problems entries. Like `keep`, the list stays the same
     * object when the owner has none.
     */
    clear(owner: ProblemOwner): void {
      if (!problems.get().some((problem) => problem.owner === owner)) return;
      problems.update((problems) =>
        problems.filter((problem) => problem.owner !== owner),
      );
    },

    /** A successful action retires its earlier failure without dropping workflow diagnoses. */
    clearAction(code: string, scope = ''): void {
      this.keep((problem) => problem.origin !== 'action' || problem.code !== code || problem.data?.['actionScope'] !== scope);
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
  });
}

export type ProblemsStore = ReturnType<typeof createProblemsStore>;
