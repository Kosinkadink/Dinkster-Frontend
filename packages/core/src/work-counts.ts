/**
 * Counts of whole-workflow work, so a test can assert that an edit to one
 * node does not revisit the workflow. Counting is off unless `countWork`
 * is running, and then costs one increment per counted call.
 */
export interface WorkCounts {
  /** Requests for a node's worked-out interface, answered from memory or not. */
  interfaceRequests: number;
  /** Interfaces worked out from the declaration. */
  interfacesFromNothing: number;
  /** Node-type declarations read and prepared. */
  declarationReads: number;
  /** Type solves of one graph. */
  typeSolves: number;
  /** Whole-graph wiring tables built (reroute index, connection table or the sources feeding every input). */
  wiringIndexes: number;
  /** Whole-workflow walks that find the fields primitive nodes feed. */
  fedFieldWalks: number;
  /** Scenes built for one graph. */
  scenes: number;
  /** Nodes laid out. */
  nodeLayouts: number;
}

let active: WorkCounts | undefined;

let uncountedDepth = 0;

export function isUncountedCheck(): boolean {
  return uncountedDepth > 0;
}

export function noteWork(kind: keyof WorkCounts): void {
  if (active !== undefined) active[kind] += 1;
}

/** Run `work` and return what it counted. Nested calls count separately. */
export function countWork<T>(work: () => T): {
  readonly result: T;
  readonly counts: Readonly<WorkCounts>;
} {
  const previous = active;
  const counts = (active = {
    interfaceRequests: 0,
    interfacesFromNothing: 0,
    declarationReads: 0,
    typeSolves: 0,
    wiringIndexes: 0,
    fedFieldWalks: 0,
    scenes: 0,
    nodeLayouts: 0,
  });
  try {
    return { result: work(), counts };
  } finally {
    active = previous;
  }
}

/** As `countWork`, for work that finishes later. Nothing else may be counted until it has. */
export async function countWorkUntilDone<T>(
  work: () => Promise<T>,
): Promise<{ readonly result: T; readonly counts: Readonly<WorkCounts> }> {
  const previous = active;
  const counts = (active = {
    interfaceRequests: 0,
    interfacesFromNothing: 0,
    declarationReads: 0,
    typeSolves: 0,
    wiringIndexes: 0,
    fedFieldWalks: 0,
    scenes: 0,
    nodeLayouts: 0,
  });
  try {
    return { result: await work(), counts };
  } finally {
    active = previous;
  }
}

/** Run a test build's own re-check of a reused result without counting it as work. */
export function uncounted<T>(check: () => T): T {
  const previous = active;
  active = undefined;
  uncountedDepth += 1;
  try {
    return check();
  } finally {
    uncountedDepth -= 1;
    active = previous;
  }
}
