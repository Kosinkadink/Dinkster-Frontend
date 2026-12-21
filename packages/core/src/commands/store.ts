/**
 * Document store: the authoritative document, revision counter, undo and
 * redo stacks, and the command registry. Implements DocumentStoreContract.
 *
 * Commit protocol per dispatch:
 *   1. look up the command; run it against a transaction builder
 *   2. command diagnostics with severity 'error' => reject, nothing applied
 *   3. run the structural invariant checker on the result document
 *   4. invariant errors => reject atomically (the working copy is discarded)
 *   5. commit: bump revision, push TransactionRecord, clear the redo stack,
 *      notify subscribers via the doc signal
 *
 * Undo/redo REPLAY recorded patches (never re-run commands), so they are
 * deterministic even if a command implementation changes between versions.
 */

import { diag, type Diagnostic } from '../diagnostics.js'
import type { BoundarySide, BoundaryNodeViewState, Json, NodeViewState, WorkflowDocument } from '../format/document.js'
import { ownJson } from '../format/json.js'
import { isValidActorId, parseOccurrenceKey } from '../ids.js'
import { checkDocument, subgraphDefIdOf } from '../invariants.js'
import { createSignal, type ReadonlySignal, type Signal } from '../reactive/signal.js'
import {
  createTransactionBuilder,
  executeCommand,
  type CommandDefinition,
  type CommandExecutionContext,
  type CommandInvocation,
  type CommandOutcome,
  type DocumentStoreContract,
  type TransactionRecord,
} from './contract.js'
import { applyOps, applyOwnedOps, getAtPath, invertOps, patchRun, type DocPath, type PatchOp } from './patch.js'
import { pruneDetachedBoundaryReroutes } from './occurrence-cleanup.js'
import { nodesChangedBy, pruneOccurrenceListCounts, storeKnownListCounts, storeStartState } from './start-state.js'
import { storeModelProfiles } from './model-profiles.js'
import { pruneUnusedBoundaryPins } from './unused-boundary-pins.js'
import { pruneOrphanedDefinitions } from './subgraph-commands.js'
import { groupMembershipAfter, type GroupGeometryResolver } from '../group-membership.js'

export type BoundaryPositionResolver = (
  document: WorkflowDocument,
  graphId: string,
) => Readonly<Record<BoundarySide, BoundaryNodeViewState>>

/** Natural row-stack height, measured by the renderer without manual-size surplus. */
export type NodeHeightResolver = (document: WorkflowDocument, graphId: string, nodeId: string) => number | undefined

/** Materialize only missing geometry; layout stays owned by the renderer. */
export function initializeBoundaryViews(
  document: WorkflowDocument,
  positionsFor: BoundaryPositionResolver,
  graphIds: readonly string[] = Object.keys(document.graphs),
): ReturnType<ReturnType<typeof createTransactionBuilder>['result']> {
  const tx = createTransactionBuilder(document)
  for (const graphId of graphIds) {
    if (!document.graphs[graphId]?.boundary) continue
    const boundary = document.view.graphs[graphId]?.boundary
    if (boundary?.inputs?.width !== undefined && boundary.outputs) continue
    const positions = positionsFor(document, graphId)
    if (!tx.current.view.graphs[graphId]) tx.set(['view', 'graphs', graphId], { nodes: {} })
    tx.set(['view', 'graphs', graphId, 'boundary'], {
      inputs: boundary?.inputs === undefined ? positions.inputs : { ...positions.inputs, ...boundary.inputs,
        ...(boundary.inputs.width === undefined && positions.inputs.width !== undefined ? { width: positions.inputs.width } : {}) },
      outputs: boundary?.outputs ?? positions.outputs,
    } as unknown as Json)
  }
  return tx.result()
}

const hasErrors = (diags: readonly Diagnostic[]): boolean =>
  diags.some((d) => d.severity === 'error')

type PreparedCommand =
  | Extract<CommandOutcome, { readonly ok: false }>
  | (Extract<CommandOutcome, { readonly ok: true }> & { readonly invocation: CommandInvocation })

/** Trusted command evaluation, including geometry and invariants, without publication. */
export type DocumentCommandEvaluator = ((
  document: WorkflowDocument,
  invocation: CommandInvocation,
) => Promise<Extract<CommandOutcome, { readonly ok: false }> |
  Omit<Extract<CommandOutcome, { readonly ok: true }>, 'doc'>>) & {
    /** The supplied invocation already captures replay decisions for this document and actor. */
    readonly sharedReplayPrepared?: boolean
  }

export type PreparedDocumentDispatch =
  | Extract<CommandOutcome, { readonly ok: false }>
  | {
      readonly ok: true
      readonly currentDocument: WorkflowDocument
      readonly currentHistory: HistorySnapshot
      readonly document: WorkflowDocument
      readonly history: HistorySnapshot
      readonly forward: readonly PatchOp[]
      readonly inverse: readonly PatchOp[]
      /** Confirmed and pending shared documents that still hold identities. */
      readonly retainedDocuments?: readonly WorkflowDocument[]
      /** Publish once, only while the captured document revision is current. */
      readonly commit: () => CommandOutcome
    }

/**
 * Observer failures must never corrupt a committed transaction (CO10): each
 * listener is isolated, the rest keep getting notified, and failures go to
 * this injectable sink (console by default - observers are a UI concern and
 * their bugs are diagnosable there).
 */
export type ListenerErrorSink = (error: unknown, context: string) => void

/** Synchronous publication policy; must not mutate the store it validates. */
export type DocumentCommitPolicy = (
  current: WorkflowDocument,
  candidate: WorkflowDocument,
  history: HistorySnapshot,
  retainedDocuments?: readonly WorkflowDocument[],
) => readonly Diagnostic[]

/** Re-record later user writes against a corrected predecessor, preserving allocation cursors. */
function rebaseHistoryRecord(document: WorkflowDocument, record: HistorySnapshotRecord): ReturnType<ReturnType<typeof createTransactionBuilder>['result']> {
  const tx = createTransactionBuilder(document)
  for (const op of replayHistoryOps(document, record.forward).applied) {
    if (op.op === 'remove') tx.remove(op.path)
    else if (op.op === 'add' && typeof op.path.at(-1) === 'number') tx.insert(op.path, op.value)
    else tx.set(op.path, op.value)
  }
  return tx.result()
}

/** Finish an undone edit in its replay record without restoring it on screen. */
export async function prepareUndoneDispatch(
  document: WorkflowDocument, history: HistorySnapshot, owner: number,
  invocation: CommandInvocation, evaluate: DocumentCommandEvaluator,
  current: () => boolean, complete: (redo: readonly HistorySnapshotRecord[]) => void,
): Promise<PreparedDocumentDispatch> {
  const stale = (): Extract<CommandOutcome, { ok: false }> => ({ ok: false,
    diagnostics: [diag('error', 'command', 'command.candidate.stale', 'Prepared history completion is stale or already consumed')] })
  try {
    let restored = document
    for (let index = history.redo.length - 1; index >= owner; index--) {
      const replay = replayHistoryOps(restored, history.redo[index]!.forward, { requireRecordedValues: true })
      if (replay.stale) return { ok: false,
        diagnostics: [diag('error', 'command', 'history.completion.conflict', 'The undone edit no longer matches the workflow')] }
      restored = replay.doc
    }
    const outcome = await evaluate(restored, invocation)
    if (!current()) return stale()
    if (!outcome.ok) return outcome
    const owned = ownJson({ forward: outcome.forward, inverse: outcome.inverse } as unknown as Json, { undefinedProps: 'reject' })
    if (!owned.ok) return { ok: false, diagnostics: [diag('error', 'command', 'command.params.notJson', `History completion is not JSON: ${owned.reason}`)] }
    const { forward, inverse } = owned.value as unknown as Pick<Extract<CommandOutcome, { ok: true }>, 'forward' | 'inverse'>
    const record = history.redo[owner]!
    const redo = history.redo.map((item, index) => index !== owner ? item : {
      ...record, forward: [...record.forward, ...forward], inverse: [...inverse, ...record.inverse],
    })
    let corrected = applyOwnedOps(restored as unknown as Json, forward) as unknown as WorkflowDocument
    for (let index = owner - 1; index >= 0; index--) {
      const replay = rebaseHistoryRecord(corrected, redo[index]!)
      corrected = replay.doc
      redo[index] = { ...redo[index]!, forward: replay.forward, inverse: replay.inverse }
    }
    let consumed = false
    return Object.freeze({ ok: true, currentDocument: document, document,
      currentHistory: history, history: { ...history, redo }, forward: [], inverse: [],
      commit: (): CommandOutcome => {
        if (consumed || !current()) return stale()
        consumed = true
        if (forward.length > 0) complete(redo)
        return { ok: true, doc: document, forward: [], inverse: [], diagnostics: outcome.diagnostics }
      } })
  } catch (error) {
    return { ok: false, diagnostics: [diag('error', 'command', 'command.threw',
      `${invocation.command}: ${error instanceof Error ? error.message : String(error)}`)] }
  }
}

/** Complete an earlier applied edit without overwriting later explicit edits. */
export async function prepareEarlierDispatch(
  document: WorkflowDocument, history: HistorySnapshot, owner: number,
  invocation: CommandInvocation, evaluate: DocumentCommandEvaluator,
  current: () => boolean,
  publish: (outcome: Extract<CommandOutcome, { ok: true }>, history: HistorySnapshot) => CommandOutcome,
): Promise<PreparedDocumentDispatch> {
  const stale = (): Extract<CommandOutcome, { ok: false }> => ({ ok: false,
    diagnostics: [diag('error', 'command', 'command.candidate.stale', 'Prepared history completion is stale or already consumed')] })
  try {
    let restored = document
    const rewind: PatchOp[] = []
    for (let index = history.undo.length - 1; index > owner; index--) {
      const replay = replayHistoryOps(restored, history.undo[index]!.inverse, { requireRecordedValues: true })
      if (replay.stale) return { ok: false,
        diagnostics: [diag('error', 'command', 'history.completion.conflict', 'Later edits no longer match the workflow')] }
      restored = replay.doc
      rewind.push(...replay.applied)
    }
    const evaluated = await evaluate(restored, invocation)
    if (!current()) return stale()
    if (!evaluated.ok) return evaluated
    const owned = ownJson({ forward: evaluated.forward, inverse: evaluated.inverse } as unknown as Json, { undefinedProps: 'reject' })
    if (!owned.ok) return { ok: false, diagnostics: [diag('error', 'command', 'command.params.notJson', `History completion is not JSON: ${owned.reason}`)] }
    const correction = owned.value as unknown as Pick<Extract<CommandOutcome, { ok: true }>, 'forward' | 'inverse'>
    if (correction.forward.length === 0) {
      let consumed = false
      return Object.freeze({ ok: true,
        currentDocument: document, currentHistory: history, document, history, forward: [], inverse: [],
        commit: (): CommandOutcome => {
          if (consumed || !current()) return stale()
          consumed = true
          return { ok: true, doc: document, forward: [], inverse: [], diagnostics: evaluated.diagnostics }
        } })
    }
    let corrected = applyOwnedOps(restored as unknown as Json, correction.forward) as unknown as WorkflowDocument
    const record = history.undo[owner]!
    const undo = [...history.undo.slice(0, owner), { ...record,
      forward: [...record.forward, ...correction.forward], inverse: [...correction.inverse, ...record.inverse] }]
    const forward = [...rewind, ...correction.forward]
    const replayLater = (record: HistorySnapshotRecord): HistorySnapshotRecord => {
      const replay = rebaseHistoryRecord(corrected, record)
      corrected = replay.doc
      return { ...record, forward: replay.forward, inverse: replay.inverse }
    }
    for (const record of history.undo.slice(owner + 1)) {
      const replay = replayLater(record)
      undo.push(replay)
      forward.push(...replay.forward)
    }
    const doc = corrected
    const redo = [...history.redo].reverse().map(replayLater).reverse()
    const diagnostics = [...evaluated.diagnostics, ...checkDocument(doc)]
    if (hasErrors(diagnostics)) return { ok: false, diagnostics }
    const nextHistory = { ...history, revision: history.revision + 1, undo, redo }
    const outcome = { ok: true as const, doc, forward, inverse: invertOps(forward), diagnostics }
    let consumed = false
    return Object.freeze({ ok: true, currentDocument: document, currentHistory: history, document: doc,
      history: nextHistory, forward, inverse: outcome.inverse,
      commit: (): CommandOutcome => {
        if (consumed || !current()) return stale()
        consumed = true
        return publish(outcome, nextHistory)
      } })
  } catch (error) {
    return { ok: false, diagnostics: [diag('error', 'command', 'command.threw',
      `${invocation.command}: ${error instanceof Error ? error.message : String(error)}`)] }
  }
}

const defaultSink: ListenerErrorSink = (error, context) => {
  // eslint-disable-next-line no-console
  console.error(`[DocumentStore] listener threw during ${context}:`, error)
}

/**
 * Allocation cursors are monotonic FOREVER, including across undo (the
 * never-reuse contract in ids.ts): replaying an inverse patch must not
 * rewind them, or a later add would remint a previously used id.
 */
function isAllocationCursor(path: readonly (string | number)[]): boolean {
  const last = path[path.length - 1]
  if (last === 'nextOrdinal')
    return path.length === 3 &&
      (path[0] === 'graphs' || path[0] === 'occurrenceTopologies')
  // Per-actor allocation cursor (shared sessions): owner.<id>.actorCursors.<actor>
  if (path.length === 4 &&
      (path[0] === 'graphs' || path[0] === 'occurrenceTopologies') &&
      path[2] === 'actorCursors') return true
  // Dynamic `seq` is a cursor ONLY at a declared DynamicPortState position
  // (shape-directed, like the subtree preservers below): a `seq` inside an
  // unknown extension object is semantic data and must replay verbatim.
  if (last === 'seq') return dynamicShapePosition(path.slice(0, -1)) === 'state'
  if (last === 'surfaceSeq') return path.length === 1
  // Per-graph group id cursor (FR1): group ids outlive their groups in
  // surface bindings, so undo must never rewind this either.
  if (last === 'groupSeq') return path.length === 4 && path[0] === 'view' && path[1] === 'graphs'
  return false
}

/**
 * Shape position of an op target inside a node's dynamic-state subtree.
 * Dynamic state EMBEDS allocation cursors: every DynamicPortState carries a
 * numeric `seq`. Commands write whole
 * subtrees here (dynamic.materialize replaces the entire `dynamic` object),
 * so cursor monotonicity must be preserved structurally.
 *
 * Preservation is SHAPE-DIRECTED, not name-directed: the document format
 * permits unknown additive properties inside dynamic state, and an unknown
 * extension object that happens to contain a numeric `seq` is semantic
 * data, not a cursor - blindly preserving it would make redo diverge from
 * the recorded forward state. Only the DECLARED positions are cursors:
 *
 *   dynamic        -> portMap    (portId -> state)
 *   dynamic.<port> -> state      (DynamicPortState)
 *
 * Everything else ('members', 'selected', unknown props) is 'outside' -
 * replayed verbatim. Direct numeric `.seq` ops are handled separately by
 * isAllocationCursor.
 */
type DynShapePos = 'portMap' | 'state' | 'outside'

function dynamicShapePosition(path: readonly (string | number)[]): DynShapePos {
  if (path.length < 5 || path[0] !== 'graphs' || path[2] !== 'nodes' || path[4] !== 'dynamic')
    return 'outside'
  if (path.length === 5) return 'portMap'
  return path.length === 6 ? 'state' : 'outside'
}

const isJsonObject = (v: Json | undefined): v is { readonly [k: string]: Json } =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

type Preserve = (current: Json | undefined, next: Json | undefined) => Json | undefined

/**
 * Record-shaped position (portMap): every entry's value is
 * preserved by `child`; keys are ids and carry no cursors themselves.
 * Returns undefined when nothing needed preserving and `next` was undefined
 * (a remove may proceed as recorded). `skip` opts individual keys out of
 * preservation entirely (their recorded op stands verbatim).
 */
const preserveRecord =
  (child: Preserve, skip?: (key: string) => boolean): Preserve =>
  (current, next) => {
    if (!isJsonObject(current)) return next
    const base: Record<string, Json> = isJsonObject(next) ? { ...next } : {}
    let changed = !isJsonObject(next) // synthesizing a skeleton counts as a change
    for (const [key, cur] of Object.entries(current)) {
      if (skip?.(key)) continue
      const merged = child(cur, base[key])
      if (merged !== undefined && merged !== base[key]) {
        base[key] = merged
        changed = true
      }
    }
    if (!changed) return next
    // A pure skeleton with nothing preserved means the remove stands.
    if (!isJsonObject(next) && Object.keys(base).length === 0) return next
    return Object.freeze(base)
  }

/**
 * DynamicPortState position: clamp the declared numeric `seq` so it never
 * rewinds below what the CURRENT document holds (CO3), creating a {seq}
 * skeleton where `next` lacks the position entirely.
 */
const preserveStateCursors: Preserve = (current, next) => {
  if (!isJsonObject(current)) return next
  const base: Record<string, Json> = isJsonObject(next) ? { ...next } : {}
  let changed = !isJsonObject(next)
  const curSeq = current['seq']
  if (typeof curSeq === 'number') {
    const nv = base['seq']
    if (typeof nv !== 'number' || nv < curSeq) {
      base['seq'] = curSeq
      changed = true
    }
  }
  if (!changed) return next
  if (!isJsonObject(next) && Object.keys(base).length === 0) return next
  return Object.freeze(base)
}

const preservePortMap: Preserve = preserveRecord(preserveStateCursors)

const preserverAt: Record<Exclude<DynShapePos, 'outside'>, Preserve> = {
  portMap: preservePortMap,
  state: preserveStateCursors,
}

/**
 * GraphViewState embeds the groupSeq allocation cursor (FR1). Whole
 * view-graph ops are recorded by ensureViewGraph (`add` + inverse `remove`)
 * and by subgraph.import (which also adds/removes the SEMANTIC graph in the
 * same batch). The inverse remove is exactly the op that would erase the
 * cursor: undoing the transaction that materialized view.graphs[g] (e.g.
 * the first view.createGroup on a graph) must not un-allocate every group
 * id it minted. Preserve the cursor structurally, like dynamic seq - but
 * ONLY for graphs whose semantic graph survives the replay batch: a
 * skeleton without its graph would be a dangling view entry
 * (I8 doc.view.danglingGraph), so un-import removes both sides verbatim.
 */
type ViewShapePos = 'graphsMap' | 'graphView' | 'nodesMap' | 'nodeView' | 'nodePosition' | 'boundaryMap' | 'boundaryView' | 'boundaryPosition' | 'outside'

function viewGraphShapePosition(path: readonly (string | number)[]): ViewShapePos {
  if (path[0] !== 'view' || path[1] !== 'graphs') return 'outside'
  if (path.length === 2) return 'graphsMap'
  if (path.length === 3) return 'graphView'
  if (path[3] === 'nodes' && path.length === 4) return 'nodesMap'
  if (path[3] === 'nodes' && path.length === 5) return 'nodeView'
  if (path[3] === 'nodes' && path.length === 6 && path[5] === 'position') return 'nodePosition'
  if (path[3] === 'boundary' && path.length === 4) return 'boundaryMap'
  if (path[3] === 'boundary' && path.length === 5) return 'boundaryView'
  if (path[3] === 'boundary' && path.length === 6 && path[5] === 'position') return 'boundaryPosition'
  return 'outside'
}

/**
 * GraphViewState position: clamp `groupSeq` so it never rewinds below what
 * the CURRENT document holds. A remove leaves the `{nodes: {}, groupSeq}`
 * skeleton - `nodes: {}` is ensureViewGraph's own shape, so every command
 * that writes under view.graphs[g].nodes keeps working after the undo.
 */
const preserveGraphViewCursor: Preserve = (current, next) => {
  if (!isJsonObject(current)) return next
  const curSeq = current['groupSeq']
  if (typeof curSeq !== 'number') return next // nothing to preserve; the op stands
  const base: Record<string, Json> = isJsonObject(next) ? { ...next } : { nodes: {} }
  const nv = base['groupSeq']
  if (typeof nv === 'number' && nv >= curSeq && isJsonObject(next)) return next
  base['groupSeq'] = typeof nv === 'number' && nv > curSeq ? nv : curSeq
  return Object.freeze(base)
}

const preserveNodeFrameNavigation: Preserve = (current, next) => {
  if (!isJsonObject(current) || !isJsonObject(current['frame']) || typeof current['frame']['open'] !== 'boolean') return next
  const base = isJsonObject(next) ? next : {}
  const frame: Record<string, Json> = isJsonObject(base['frame']) ? { ...base['frame'] } : {}
  for (const key of ['open', 'neighbours', 'boundaryNeighbours']) {
    if (current['frame'][key] === undefined) delete frame[key]
    else frame[key] = current['frame'][key]
  }
  return { ...base, frame }
}

/**
 * Whole graphs.<g>.actorCursors map ops: the FIRST actor allocation on a
 * graph creates the map in one op (its inverse removes the whole map), so
 * undo must clamp per key like every other cursor - a remove keeps every
 * actor's high-water mark, an add/replace merges each key upward. Direct
 * numeric per-actor ops are handled by isAllocationCursor.
 */
const isActorCursorsMap = (path: readonly (string | number)[]): boolean =>
  path.length === 3 &&
  (path[0] === 'graphs' || path[0] === 'occurrenceTopologies') &&
  path[2] === 'actorCursors'

const preserveNumericCursor: Preserve = (current, next) =>
  typeof current === 'number' && (typeof next !== 'number' || next < current) ? current : next

const preserveActorCursorsMap: Preserve = preserveRecord(preserveNumericCursor)

/**
 * Occurrence topology records embed their own link-allocation cursors. Undo
 * of the first local link keeps a minimal owner/body/empty-links skeleton so
 * neither the solo nor any actor-scoped id can be minted again. Semantic
 * links, suppressions, and extensions still replay exactly.
 */
const preserveOccurrenceTopologyCursors: Preserve = (current, next) => {
  if (!isJsonObject(current)) return next
  const curNext = current['nextOrdinal']
  const curActors = current['actorCursors']
  const hasCursor =
    (typeof curNext === 'number' && curNext > 0) ||
    (isJsonObject(curActors) && Object.values(curActors).some((cursor) =>
      typeof cursor === 'number' && cursor > 0))
  if (!hasCursor && next === undefined) return next

  const base: Record<string, Json> = isJsonObject(next)
    ? { ...next }
    : {
        owner: current['owner']!,
        bodyGraph: current['bodyGraph']!,
        links: {},
        nextOrdinal: 0,
      }
  let changed = !isJsonObject(next)
  if (typeof curNext === 'number') {
    const nextCursor = base['nextOrdinal']
    if (typeof nextCursor !== 'number' || nextCursor < curNext) {
      base['nextOrdinal'] = curNext
      changed = true
    }
  }
  const actors = preserveActorCursorsMap(curActors, base['actorCursors'])
  if (actors !== undefined && actors !== base['actorCursors']) {
    base['actorCursors'] = actors
    changed = true
  }
  return changed ? Object.freeze(base) : next
}

const makePreserveOccurrenceTopologiesMap = (survivingOccurrences: ReadonlySet<string>): Preserve =>
  preserveRecord(preserveOccurrenceTopologyCursors, (key) => !survivingOccurrences.has(key))

type OccurrenceTopologyShapePos = 'map' | 'topology' | 'outside'

function occurrenceTopologyShapePosition(
  path: readonly (string | number)[],
): OccurrenceTopologyShapePos {
  if (path[0] !== 'occurrenceTopologies') return 'outside'
  if (path.length === 1) return 'map'
  if (path.length === 2) return 'topology'
  return 'outside'
}


// Documents known to be valid JSON, deep-frozen and reachable by no one who could change them.
const ownedDocuments = new WeakSet<WorkflowDocument>()

/**
 * The document as a store holds it: validated as JSON, copied and
 * deep-frozen. One already owned is returned as it is.
 */
export function ownedDocument(document: WorkflowDocument): WorkflowDocument {
  if (ownedDocuments.has(document)) return document
  const owned = ownJson(document as unknown as Json)
  if (!owned.ok) throw new Error(`DocumentStore: initial document is not JSON: ${owned.reason}`)
  const copy = owned.value as unknown as WorkflowDocument
  ownedDocuments.add(copy)
  return copy
}

/** Apply foreign ops to a document. The result of patching an owned document is owned: its new parts are owned copies, the rest is shared. */
export function applyOpsToDocument(document: WorkflowDocument, ops: unknown): WorkflowDocument {
  const next = applyOps(document as unknown as Json, ops) as unknown as WorkflowDocument
  if (ownedDocuments.has(document)) ownedDocuments.add(next)
  return next
}

/**
 * One committed change to the store, however it happened. `patch` is the
 * ops actually APPLIED to the document by this commit: the record's forward
 * ops for dispatch/redo, its inverse ops for undo. `revision` is the
 * counter after the commit. This is the raw feed DocumentSession adapts
 * into envelope-shaped ops.
 */
export interface TransactionEvent {
  readonly kind: 'dispatch' | 'undo' | 'redo'
  readonly record: TransactionRecord
  readonly revision: number
  readonly patch: readonly PatchOp[]
}

export class DocumentStore implements DocumentStoreContract {
  private readonly docSignal: Signal<WorkflowDocument>
  /**
   * Authoritative committed document (FR2). Commits update this field
   * synchronously so a reentrant dispatch from inside a notification builds
   * on the real document, while observer notification is serialized through
   * the queue below.
   */
  private currentDoc: WorkflowDocument
  private revisionCounter = 0
  private readonly undoStack: TransactionRecord[] = []
  private readonly redoStack: TransactionRecord[] = []
  private readonly txListeners = new Set<(event: TransactionEvent) => void>()
  /**
   * Reentrancy-safe notification FIFO (FR2): a document or transaction
   * listener may synchronously dispatch again. Without the queue, the
   * nested commit's notifications would OVERTAKE the outer commit's
   * (listeners see revision 2 before revision 1, and the outer event
   * would read a moved revisionCounter). Every commit enqueues its
   * (doc, event) pair; only the outermost commit drains, so every
   * listener observes documents and events in exact commit order.
   */
  private readonly notifyQueue: { doc: WorkflowDocument; event: TransactionEvent }[] = []
  private notifying = false

  constructor(
    initial: WorkflowDocument,
    private readonly commands: ReadonlyMap<string, CommandDefinition>,
    /** Undo depth bound; oldest transactions fall off. */
    private readonly maxUndo = 200,
    private readonly onListenerError: ListenerErrorSink = defaultSink,
    private readonly executionContext: () => CommandExecutionContext = () => ({ kind: 'initial' }),
    private readonly validateCommit?: DocumentCommitPolicy,
    private readonly boundaryPositionsFor?: BoundaryPositionResolver,
    private readonly nodeHeightFor?: NodeHeightResolver,
    private readonly groupGeometryFor?: GroupGeometryResolver,
  ) {
    // Ownership boundary (CO1): the store never retains or exposes caller-
    // mutable data. The initial document is validated, deep-copied, and
    // deep-frozen once here; every later commit preserves frozenness by
    // construction (frozen op values + frozen path copies in applyOps).
    // A document already validated, copied and frozen that way is taken as it is: copying it again for every store
    // would cost time in step with its size, and would give its unchanged nodes new identities.
    this.currentDoc = ownedDocument(initial)
    this.docSignal = createSignal<WorkflowDocument>(
      this.currentDoc,
      Object.is,
      (error) => this.onListenerError(error, 'document notify'),
    )
  }

  get doc(): WorkflowDocument {
    return this.currentDoc
  }

  get revision(): number {
    return this.revisionCounter
  }

  /** Reactive view of the document; the UI subscribes here. */
  get document(): ReadonlySignal<WorkflowDocument> {
    return this.docSignal
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0
  }

  /** Subscribe to every committed change (dispatch, undo, redo). */
  onTransaction(listener: (event: TransactionEvent) => void): () => void {
    this.txListeners.add(listener)
    return () => this.txListeners.delete(listener)
  }

  /**
   * Commit a document and deliver notifications in commit order (FR2).
   * The document becomes authoritative IMMEDIATELY (a reentrant dispatch
   * builds on it); the docSignal update and transaction event are queued,
   * and only the outermost commit drains, so a listener that dispatches
   * synchronously can never make later listeners see revisions out of
   * order or the outer event report a moved revision.
   */
  private commit(doc: WorkflowDocument, event: TransactionEvent): void {
    this.currentDoc = doc
    ownedDocuments.add(doc)
    this.notifyQueue.push({ doc, event })
    if (this.notifying) return
    this.notifying = true
    try {
      for (let next = this.notifyQueue.shift(); next; next = this.notifyQueue.shift()) {
        this.docSignal.set(next.doc)
        this.emit(next.event)
      }
    } finally {
      this.notifying = false
    }
  }

  private emit(event: TransactionEvent): void {
    // CO10: one throwing observer must not starve the rest or unwind into
    // the committed dispatch.
    for (const l of [...this.txListeners]) {
      try {
        l(event)
      } catch (e) {
        // A throwing injected sink must not unwind into the committed
        // dispatch either (CO10 applies to the sink itself).
        try {
          this.onListenerError(e, 'transaction notify')
        } catch (sinkError) {
          // eslint-disable-next-line no-console
          console.error('[DocumentStore] error sink threw:', sinkError)
        }
      }
    }
  }

  private ownDispatch(invocation: CommandInvocation): Extract<CommandOutcome, { ok: false }> | { readonly ok: true; readonly invocation: CommandInvocation } {
    const def = this.commands.get(invocation.command)
    if (!def) {
      return {
        ok: false,
        diagnostics: [
          diag('error', 'command', 'command.unknown', `unknown command '${invocation.command}'`),
        ],
      }
    }

    // Actor ingress (shared sessions): the actor is embedded verbatim in
    // minted ids, so it must be a valid id fragment BEFORE any command runs.
    // Rejecting here keeps the guarantee document-wide instead of
    // per-allocation-site.
    if (invocation.actor !== undefined && !isValidActorId(invocation.actor)) {
      return {
        ok: false,
        diagnostics: [
          diag('error', 'command', 'command.actor.invalid', `Actor ${JSON.stringify(invocation.actor)}: id contains characters outside [A-Za-z0-9_-]`),
        ],
      }
    }

    // Params ownership (CO1/CO2): the invocation is retained in the undo
    // stack and emitted to observers, so it must be JSON and must not alias
    // caller-mutable data. One normalize+freeze here covers both.
    // 'reject' undefined props: a map entry like {values: {x: undefined}}
    // must be an atomic rejection, not a silently smaller commit.
    const ownedParams = ownJson(invocation.params, { undefinedProps: 'reject' })
    if (!ownedParams.ok) {
      return {
        ok: false,
        diagnostics: [
          diag('error', 'command', 'command.params.notJson', `${invocation.command}: params are not JSON: ${ownedParams.reason}`),
        ],
      }
    }
    const ownedInvocation: CommandInvocation = Object.freeze({
      command: invocation.command,
      params: ownedParams.value,
      ...(invocation.actor !== undefined ? { actor: invocation.actor } : {}),
      ...(invocation.historyGroup === undefined ? {} : { historyGroup: Object.freeze({ ...invocation.historyGroup }) }),
    })
    return { ok: true, invocation: ownedInvocation }
  }

  private evaluateDispatch(invocation: CommandInvocation): PreparedCommand {
    const owned = this.ownDispatch(invocation)
    if (!owned.ok) return owned
    const ownedInvocation = owned.invocation
    const def = this.commands.get(ownedInvocation.command)!
    const tx = createTransactionBuilder(this.doc, ownedInvocation.actor)
    let commandDiags: readonly Diagnostic[]
    try {
      const context = this.executionContext()
      commandDiags = executeCommand(def, this.doc, ownedInvocation.params, tx, context)
      if (!def.replaysHistory && !hasErrors(commandDiags)) {
        pruneOrphanedDefinitions(this.doc, tx)
        pruneUnusedBoundaryPins(this.doc, tx)
        pruneDetachedBoundaryReroutes(this.doc, tx)
      }
      if (context.kind === 'initial' && !hasErrors(commandDiags) && !def.replaysHistory) pruneOccurrenceListCounts(tx)
      // The last part of every command: a required choice that now exists
      // with nothing stored gets its start key, and a group that grows by hand
      // its minimum members, in the same undo step.
      const resolve = context.kind === 'initial' && !hasErrors(commandDiags) ? context.schemaResolverFor?.(tx.current) : undefined
      if (resolve !== undefined) {
        // History restores recorded values, including an absent default.
        if (!def.replaysHistory) {
          const touched = nodesChangedBy(tx.current, tx.forward)
          if (def.id !== 'node.applyModelProfile') storeModelProfiles(this.doc, tx, resolve, touched)
          storeStartState(tx, resolve, touched)
        }
        if (!def.replaysHistory && tx.forward.some((op) =>
          op.path[0] === 'graphs' || op.path[0] === 'occurrenceTopologies' || op.path[0] === 'occurrenceListCounts')) {
          storeKnownListCounts(tx, resolve)
        }
      }
      if (context.kind === 'initial' && !hasErrors(commandDiags) && !def.replaysHistory && this.nodeHeightFor) {
        for (const [graphId, graph] of Object.entries(tx.current.view.graphs)) {
          if (graph === this.doc.view.graphs[graphId]) continue
          for (const [nodeId, view] of Object.entries(graph.nodes)) {
            const before = this.doc.view.graphs[graphId]?.nodes[nodeId]
            if (!view.size || !before?.size || !jsonSameValue(view.size, before.size) ||
              (jsonSameValue(view.editors, before.editors) && jsonSameValue(view.sections, before.sections) &&
                jsonSameValue(view.lines, before.lines))) continue
            const oldHeight = this.nodeHeightFor(this.doc, graphId, nodeId)
            const newHeight = this.nodeHeightFor(tx.current, graphId, nodeId)
            if (oldHeight === undefined || newHeight === undefined || oldHeight === newHeight) continue
            tx.set(['view', 'graphs', graphId, 'nodes', nodeId, 'size'], {
              width: view.size.width,
              height: Math.max(0, Math.max(view.size.height, oldHeight) + newHeight - oldHeight),
            })
          }
        }
      }
      if (!hasErrors(commandDiags) && !def.replaysHistory && tx.forward.length > 0 && this.groupGeometryFor) {
        for (const [graphId, view] of Object.entries(tx.current.view.graphs)) {
          if (view === this.doc.view.graphs[graphId] && tx.current.graphs[graphId] === this.doc.graphs[graphId]) continue
          if (!Object.keys(view.groups ?? {}).length && !this.doc.view.graphs[graphId]?.groupMembership) continue
          const membership = groupMembershipAfter(this.doc, tx.current, graphId, ownedInvocation, this.groupGeometryFor)
          if (!jsonSameValue(view.groupMembership as unknown as Json, membership as unknown as Json))
            tx.set(['view', 'graphs', graphId, 'groupMembership'], membership as unknown as Json)
        }
      }
      if (!hasErrors(commandDiags) && !def.replaysHistory && tx.forward.length > 0 && this.boundaryPositionsFor) {
        const changedGraphs = new Set(Object.keys(tx.current.graphs).filter((id) =>
          tx.current.graphs[id] !== this.doc.graphs[id] ||
          tx.current.view.graphs[id] !== this.doc.view.graphs[id]))
        // Definitions resize their enclosing instances; edited instances resize entered panels.
        for (const changed of changedGraphs) {
          for (const node of Object.values(tx.current.graphs[changed]?.nodes ?? {})) {
            const child = subgraphDefIdOf(node.type)
            if (child !== undefined && node !== this.doc.graphs[changed]?.nodes[node.id]) changedGraphs.add(child)
          }
          for (const graph of Object.values(tx.current.graphs)) {
            if (Object.values(graph.nodes).some((node) => subgraphDefIdOf(node.type) === changed)) changedGraphs.add(graph.id)
          }
        }
        const initialized = initializeBoundaryViews(tx.current, (candidate, graphId) =>
          this.boundaryPositionsFor!(this.doc.graphs[graphId]?.boundary ? this.doc : candidate, graphId), [...changedGraphs])
        for (const op of initialized.forward) {
          if (op.op !== 'remove') tx.set(op.path, op.value as Json)
        }
        for (const graphId of changedGraphs) {
          const panel = tx.current.view.graphs[graphId]?.boundary?.inputs
          if (panel?.width === undefined) continue
          const measured = this.boundaryPositionsFor(tx.current, graphId).inputs
          if (measured.width === undefined) continue
          const previous = this.doc.graphs[graphId]?.boundary === undefined ? undefined
            : this.doc.view.graphs[graphId]?.boundary?.inputs?.position ?? this.boundaryPositionsFor(this.doc, graphId).inputs.position
          const moved = previous !== undefined && (previous.x !== panel.position.x || previous.y !== panel.position.y)
          const next = { ...panel, position: moved ? panel.position : measured.position, width: measured.width }
          if (!jsonSameValue(panel as unknown as Json, next as unknown as Json))
            tx.set(['view', 'graphs', graphId, 'boundary', 'inputs'], next as unknown as Json)
        }
      }
    } catch (e) {
      return {
        ok: false,
        diagnostics: [
          diag('error', 'command', 'command.threw', `${invocation.command}: ${e instanceof Error ? e.message : String(e)}`),
        ],
      }
    }
    if (hasErrors(commandDiags)) return { ok: false, diagnostics: commandDiags }

    const { doc, forward, inverse } = tx.result()
    if (forward.length === 0) {
      // No-op commands succeed without a transaction (nothing to undo).
      return { ok: true, doc: this.doc, forward, inverse, diagnostics: commandDiags, invocation: ownedInvocation }
    }

    const invariantDiags = checkDocument(doc)
    if (hasErrors(invariantDiags)) {
      return { ok: false, diagnostics: [...commandDiags, ...invariantDiags] }
    }

    return { ok: true, doc, forward, inverse, diagnostics: [...commandDiags, ...invariantDiags], invocation: ownedInvocation }
  }

  prepareDispatch(invocation: CommandInvocation): PreparedDocumentDispatch {
    const prepared = this.evaluateDispatch(invocation)
    if (!prepared.ok) return prepared
    return this.stageDispatch(prepared)
  }

  /** Stage a trusted background evaluation only while its original authority is current. */
  async prepareDispatchAsync(invocation: CommandInvocation, evaluate: DocumentCommandEvaluator): Promise<PreparedDocumentDispatch> {
    const currentDocument = this.doc
    const revision = this.revision
    const undo = this.undoStack.slice()
    const redo = this.redoStack.slice()
    const owned = this.ownDispatch(invocation)
    if (!owned.ok) return owned
    const ownedInvocation = owned.invocation
    const redoOwner = invocation.historyGroup?.continuation === true
      ? redo.findIndex((record) => record.historyGroup === invocation.historyGroup!.id) : -1
    if (redoOwner >= 0) return prepareUndoneDispatch(currentDocument, this.historySnapshot(), redoOwner, ownedInvocation, evaluate,
      () => this.doc === currentDocument && this.revision === revision &&
        this.undoStack.length === undo.length && this.undoStack.every((record, index) => record === undo[index]) &&
        this.redoStack.length === redo.length && this.redoStack.every((record, index) => record === redo[index]),
      (records) => {
        records.forEach((record, index) => { this.redoStack[index] = Object.freeze({ ...redo[index]!, ...record }) })
      })
    const owner = invocation.historyGroup?.continuation === true
      ? undo.findIndex((record) => record.historyGroup === invocation.historyGroup!.id) : -1
    if (owner >= 0 && (owner < undo.length - 1 || redo.length > 0)) {
      return prepareEarlierDispatch(currentDocument, this.historySnapshot(), owner, ownedInvocation, evaluate,
        () => this.doc === currentDocument && this.revision === revision &&
          this.undoStack.length === undo.length && this.undoStack.every((record, index) => record === undo[index]) &&
          this.redoStack.length === redo.length && this.redoStack.every((record, index) => record === redo[index]),
        (outcome, history) => {
          const diagnostics = this.validateCommit?.(currentDocument, outcome.doc, this.historySnapshot()) ?? []
          if (hasErrors(diagnostics)) return { ok: false, diagnostics }
          history.undo.forEach((record, index) => { this.undoStack[index] = Object.freeze({ ...undo[index]!, ...record }) })
          history.redo.forEach((record, index) => { this.redoStack[index] = Object.freeze({ ...redo[index]!, ...record }) })
          const revision = ++this.revisionCounter
          const record = Object.freeze({ revision, invocation: ownedInvocation, forward: outcome.forward,
            inverse: outcome.inverse, timestamp: Date.now(), historyGroup: ownedInvocation.historyGroup!.id })
          this.commit(outcome.doc, Object.freeze({ kind: 'dispatch' as const, record, revision, patch: outcome.forward }))
          return outcome
        })
    }
    let outcome: Awaited<ReturnType<DocumentCommandEvaluator>>
    try {
      outcome = await evaluate(currentDocument, ownedInvocation)
    } catch (error) {
      return { ok: false, diagnostics: [diag('error', 'command', 'command.threw', `${invocation.command}: ${error instanceof Error ? error.message : String(error)}`)] }
    }
    if (this.doc !== currentDocument || this.revision !== revision ||
      this.undoStack.length !== undo.length || this.undoStack.some((record, index) => record !== undo[index]) ||
      this.redoStack.length !== redo.length || this.redoStack.some((record, index) => record !== redo[index])) {
      return { ok: false, diagnostics: [diag('error', 'command', 'command.candidate.stale', 'Prepared command is stale or already consumed')] }
    }
    if (!outcome.ok) return outcome
    // Own only the returned patches, not a cloned whole document. Unchanged
    // branches retain their identity for subscriptions and subsequent inputs.
    const patches = ownJson({ forward: outcome.forward, inverse: outcome.inverse } as unknown as Json, { undefinedProps: 'reject' })
    if (!patches.ok) return { ok: false, diagnostics: [diag('error', 'command', 'command.params.notJson', `Command evaluation is not JSON: ${patches.reason}`)] }
    const { forward, inverse } = patches.value as unknown as Pick<Extract<CommandOutcome, { ok: true }>, 'forward' | 'inverse'>
    try {
      const doc = applyOwnedOps(currentDocument as unknown as Json, forward) as unknown as WorkflowDocument
      return this.stageDispatch({ ...outcome, doc, forward, inverse, invocation: ownedInvocation })
    } catch (error) {
      return { ok: false, diagnostics: [diag('error', 'command', 'command.threw', `${invocation.command}: ${error instanceof Error ? error.message : String(error)}`)] }
    }
  }

  private stageDispatch(prepared: Extract<PreparedCommand, { ok: true }>): PreparedDocumentDispatch {
    const { invocation: ownedInvocation, ...outcome } = prepared
    const revision = this.revision
    const currentDocument = this.doc
    const freezeHistory = (history: HistorySnapshot): HistorySnapshot => Object.freeze({
      revision: history.revision,
      undo: Object.freeze(history.undo.map((record) => Object.freeze(record))),
      redo: Object.freeze(history.redo.map((record) => Object.freeze(record))),
    })
    const currentHistory = freezeHistory(this.historySnapshot())
    const undo = [...currentHistory.undo]
    const recordHistory = this.commands.get(ownedInvocation.command)?.history !== 'omit'
    const group = ownedInvocation.historyGroup
    const owner = group?.continuation === true ? undo.findIndex((record) => record.historyGroup === group.id) : -1
    if (group?.continuation === true && owner < 0) return {
      ok: false, diagnostics: [diag('error', 'command', 'history.owner.missing', 'The edit being completed is no longer in Undo')],
    }
    if (recordHistory && outcome.forward.length > 0) {
      const record = { forward: outcome.forward, inverse: outcome.inverse,
        ...(group === undefined ? {} : { historyGroup: group.id }) }
      appendHistoryRecord(undo, record, owner, this.maxUndo)
    }
    const history = freezeHistory({
      revision: revision + (outcome.forward.length > 0 ? 1 : 0),
      undo,
      redo: recordHistory && outcome.forward.length > 0 ? [] : currentHistory.redo,
    })
    let consumed = false
    return Object.freeze({
      ok: true,
      currentDocument,
      currentHistory,
      document: outcome.doc,
      history,
      forward: outcome.forward,
      inverse: outcome.inverse,
      commit: (): CommandOutcome => {
        if (consumed || this.revision !== revision || this.doc !== currentDocument ||
          this.undoStack.length !== currentHistory.undo.length || this.redoStack.length !== currentHistory.redo.length) {
          return { ok: false, diagnostics: [diag('error', 'command', 'command.candidate.stale', 'Prepared command is stale or already consumed')] }
        }
        consumed = true
        const diagnostics = this.validateCommit?.(currentDocument, outcome.doc, currentHistory) ?? []
        if (hasErrors(diagnostics)) return { ok: false, diagnostics }
        return this.publishDispatch(ownedInvocation, outcome)
      },
    })
  }

  dispatch(invocation: CommandInvocation): CommandOutcome {
    const prepared = this.prepareDispatch(invocation)
    return prepared.ok ? prepared.commit() : prepared
  }

  private publishDispatch(ownedInvocation: CommandInvocation, outcome: Extract<CommandOutcome, { readonly ok: true }>): CommandOutcome {
    const { doc, forward, inverse } = outcome
    if (forward.length === 0) return outcome
    this.revisionCounter += 1
    // FR2: capture the revision NOW - a reentrant dispatch from inside the
    // commit's notifications moves revisionCounter before this frame ends.
    const revision = this.revisionCounter
    const record: TransactionRecord = Object.freeze({
      revision,
      invocation: ownedInvocation,
      forward,
      inverse,
      timestamp: Date.now(),
      ...(ownedInvocation.historyGroup === undefined ? {} : { historyGroup: ownedInvocation.historyGroup.id }),
    })
    if (this.commands.get(ownedInvocation.command)?.history !== 'omit') {
      const owner = ownedInvocation.historyGroup?.continuation === true
        ? this.undoStack.findIndex((item) => item.historyGroup === record.historyGroup) : -1
      if (owner >= 0) {
        const previous = this.undoStack[owner]!
        this.undoStack[owner] = Object.freeze({ ...previous, forward: [...previous.forward, ...forward], inverse: [...inverse, ...previous.inverse] })
      } else this.undoStack.push(record)
      if (this.undoStack.length > this.maxUndo) this.undoStack.shift()
      this.redoStack.length = 0
    }
    this.commit(doc, Object.freeze({ kind: 'dispatch' as const, record, revision, patch: forward }))
    return outcome
  }

  /**
   * Replay recorded ops, skipping any that would REWIND an allocation
   * cursor (CO3): ids are never reused, so undoing an add removes the node
   * but keeps nextOrdinal/seq at their high-water mark. Returns the ops
   * actually applied - events must report reality, not the recording.
   */
  private replay(ops: readonly PatchOp[]): { doc: WorkflowDocument; applied: readonly PatchOp[] } {
    return replayHistoryOps(this.doc, ops)
  }

  undo(): boolean {
    const record = this.undoStack.at(-1)
    if (!record) return false
    const { doc, applied } = this.replay(record.inverse)
    if (hasErrors(this.validateCommit?.(this.doc, doc, this.historySnapshot()) ?? [])) return false
    this.undoStack.pop()
    this.redoStack.push(record)
    this.revisionCounter += 1
    const revision = this.revisionCounter
    this.commit(doc, Object.freeze({ kind: 'undo' as const, record, revision, patch: applied }))
    return true
  }

  redo(): boolean {
    const record = this.redoStack.at(-1)
    if (!record) return false
    const { doc, applied } = this.replay(record.forward)
    if (hasErrors(this.validateCommit?.(this.doc, doc, this.historySnapshot()) ?? [])) return false
    this.redoStack.pop()
    this.undoStack.push(record)
    this.revisionCounter += 1
    const revision = this.revisionCounter
    this.commit(doc, Object.freeze({ kind: 'redo' as const, record, revision, patch: applied }))
    return true
  }

  /**
   * Replay recorded patches, such as an earlier record's inverse, as one new
   * undo step on top of whatever was done since. Refused, changing nothing,
   * when the document no longer holds the values the patches were recorded
   * against, when they no longer fit it, or when the result breaks an
   * invariant: an edit made since is never overwritten.
   */
  replayRecorded(ops: readonly PatchOp[]): boolean {
    let replay: ReturnType<typeof replayHistoryOps>
    try {
      replay = replayHistoryOps(this.doc, ops, { requireRecordedValues: true })
    } catch {
      return false
    }
    if (replay.stale || replay.applied.length === 0) return false
    if (hasErrors(this.validateCommit?.(this.doc, replay.doc, this.historySnapshot()) ?? [])) return false
    this.publishDispatch(Object.freeze({ command: 'history.replay', params: null }), {
      ok: true,
      doc: replay.doc,
      forward: Object.freeze(replay.applied),
      inverse: Object.freeze(invertOps(replay.applied)),
      diagnostics: [],
    })
    return true
  }

  /**
   * Adopt the CURRENT document as the history baseline: drop every undo and
   * redo record without touching the document or revision. For open-time
   * normalization passes (e.g. silently upgrading stock seed documents to a
   * backend's canonical types) whose result should look born-this-way - a
   * fresh tab must not carry an undo step back to a state the user never
   * authored. No transaction event fires: the document did not change.
   */
  clearHistory(): void {
    this.undoStack.length = 0
    this.redoStack.length = 0
  }

  /**
   * The undo/redo stacks' patches, oldest first, detached from store
   * internals. History stays session-local by contract (inverses never ride
   * the wire); this exists so a same-document session replacement can carry
   * the user's undo history across the swap.
   */
  historySnapshot(): HistorySnapshot {
    const detach = (records: readonly TransactionRecord[]): HistorySnapshotRecord[] =>
      records.map((record) => ({ forward: record.forward, inverse: record.inverse,
        ...(record.historyGroup === undefined ? {} : { historyGroup: record.historyGroup }) }))
    return { revision: this.revision, undo: detach(this.undoStack), redo: detach(this.redoStack) }
  }
}

/** One history record's patches, valid only against the document they were recorded on. */
export interface HistorySnapshotRecord {
  readonly forward: readonly PatchOp[]
  readonly inverse: readonly PatchOp[]
  readonly historyGroup?: string
}

/** Append an undo record, or extend its existing owner, under the same bound. */
export function appendHistoryRecord(undo: HistorySnapshotRecord[], record: HistorySnapshotRecord, owner: number, maxUndo: number): void {
  if (owner >= 0) undo[owner] = { ...undo[owner]!, forward: [...undo[owner]!.forward, ...record.forward], inverse: [...record.inverse, ...undo[owner]!.inverse] }
  else undo.push(record)
  if (undo.length > maxUndo) undo.shift()
}

/** Undo/redo history detached from a store or session, oldest record first. */
export interface HistorySnapshot {
  readonly revision: number
  readonly undo: readonly HistorySnapshotRecord[]
  readonly redo: readonly HistorySnapshotRecord[]
}

/** Structural JSON equality: value shape, not serialization order. */
export function jsonSameValue(a: Json | undefined, b: Json | undefined): boolean {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((v, i) => jsonSameValue(v, b[i]))
  }
  if (!isJsonObject(a) || !isJsonObject(b)) return false
  const ak = Object.keys(a)
  if (ak.length !== Object.keys(b).length) return false
  return ak.every((k) => Object.prototype.hasOwnProperty.call(b, k) && jsonSameValue(a[k], b[k]))
}

/**
 * Replay recorded ops against `doc`, skipping/clamping any that would
 * REWIND an allocation cursor (CO3): ids are never reused, so undoing an
 * add removes the node but keeps nextOrdinal/seq at their high-water
 * mark. Returns the document after replay and the ops actually applied -
 * events must report reality, not the recording. Shared by DocumentStore
 * undo/redo and the shared session's session-local history replay.
 *
 * With `requireRecordedValues`, every verbatim-replayed op must still find
 * the document value it recorded (remove/replace: current deep-equals its
 * oldValue; object add: target absent; array add: insertion index in bounds)
 * or replay stops with `stale` set to the offending op.
 * Cursor-clamped ops are exempt - they are rewritten against
 * the current document, never replayed. The shared session sets this so a
 * history record can never force-apply over a foreign actor's edit; the
 * local store keeps classical replay semantics (single writer - values can
 * only be what the history says they are).
 */
export function replayHistoryOps(
  doc: WorkflowDocument,
  ops: readonly PatchOp[],
  options?: { readonly requireRecordedValues?: boolean },
): { doc: WorkflowDocument; applied: readonly PatchOp[]; stale?: PatchOp } {
  const run = patchRun(doc as unknown as Json)
  const applied: PatchOp[] = []
  // FINAL semantic graph membership after this batch: a cursor skeleton
  // must not outlive its graph (I8 doc.view.danglingGraph). subgraph.
  // import records whole graphs[g] + view.graphs[g] adds, so undoing it
  // removes BOTH - when the graph itself leaves, its view-graph remove
  // must stand verbatim, not be converted into a {nodes, groupSeq}
  // skeleton. Membership starts from the current document and applies
  // whole ['graphs'] map ops AND exact ['graphs', g] ops in order, so
  // remove-then-re-add batches keep preservation on and whole-map
  // replacements count too; precomputed over the whole batch because
  // the inverse (reversed) order removes the view graph BEFORE the
  // graph.
  const survivingGraphs = new Set<string>(Object.keys(doc.graphs ?? {}))
  for (const op of ops) {
    if (op.path.length === 1 && op.path[0] === 'graphs') {
      survivingGraphs.clear()
      if (op.op !== 'remove' && isJsonObject(op.value))
        for (const k of Object.keys(op.value)) survivingGraphs.add(k)
    } else if (op.path.length === 2 && op.path[0] === 'graphs' && typeof op.path[1] === 'string') {
      if (op.op === 'remove') survivingGraphs.delete(op.path[1])
      else survivingGraphs.add(op.path[1])
    }
  }
  const semanticFinal = applyOwnedOps(doc as unknown as Json, ops.filter((op) =>
    op.path[0] === 'graphs' && (
      op.path.length <= 2 ||
      op.path[2] === 'nodes' && (op.path.length <= 4 || op.path[4] === 'type')
    ),
  )) as unknown as WorkflowDocument
  const frameSurvives = (graphId: string, nodeId: string): boolean => {
    const before = doc.graphs[graphId]?.nodes[nodeId]
    const after = semanticFinal.graphs[graphId]?.nodes[nodeId]
    return after !== undefined && after.type === before?.type && subgraphDefIdOf(after.type) !== undefined
  }
  const preserveFrame = (graphId: string, nodeId: string, comparing = false): boolean => comparing
    ? subgraphDefIdOf(doc.graphs[graphId]?.nodes[nodeId]?.type ?? '') !== undefined
    : frameSurvives(graphId, nodeId)
  // Only views that hold a frame can record a displacement; a whole-map op
  // asks once per node, so the frames of a graph are listed once.
  type Frame = NonNullable<NodeViewState['frame']>
  const framesByGraph = [new Map<string, readonly Frame[]>(), new Map<string, readonly Frame[]>()] as const
  const framesOf = (graphId: string, comparing: boolean): readonly Frame[] => {
    const known = framesByGraph[comparing ? 1 : 0]
    let frames = known.get(graphId)
    if (frames === undefined) {
      frames = Object.entries(doc.view.graphs[graphId]?.nodes ?? {}).flatMap(([frameId, view]) =>
        view.frame !== undefined && preserveFrame(graphId, frameId, comparing) ? [view.frame] : [])
      known.set(graphId, frames)
    }
    return frames
  }
  const preservePosition = (graphId: string, id: string, boundary: boolean, comparing = false): Preserve => (current, next) => {
    for (const frame of framesOf(graphId, comparing)) {
      const displacement = boundary ? frame.boundaryNeighbours?.[id as 'inputs' | 'outputs'] : frame.neighbours?.[id]
      if (displacement !== undefined && jsonSameValue(current, displacement.after) &&
        jsonSameValue(next, displacement.before)) return current
    }
    return next
  }
  const preserveViewNode = (graphId: string, nodeId: string, comparing = false, boundary = false): Preserve => (current, next) => {
    if (!comparing && !boundary && semanticFinal.graphs[graphId]?.nodes[nodeId] === undefined) return next
    const kept = !boundary && preserveFrame(graphId, nodeId, comparing) ? preserveNodeFrameNavigation(current, next) : next
    const position = preservePosition(graphId, nodeId, boundary, comparing)(
      isJsonObject(current) ? current['position'] : undefined, isJsonObject(kept) ? kept['position'] : undefined)
    return position === undefined || position === (isJsonObject(kept) ? kept['position'] : undefined)
      ? kept : { ...(isJsonObject(kept) ? kept : {}), position }
  }
  const preserveViewNodes = (graphId: string, comparing = false, boundary = false): Preserve => (current, next) => {
    if (!isJsonObject(current)) return next
    const base: Record<string, Json> = isJsonObject(next) ? { ...next } : {}
    for (const [id, view] of Object.entries(current)) {
      const kept = preserveViewNode(graphId, id, comparing, boundary)(view, base[id])
      if (kept !== undefined) base[id] = kept
    }
    return Object.keys(base).length === 0 && next === undefined ? next : base
  }
  const preserveViewGraph = (graphId: string, comparing = false): Preserve => (current, next) => {
    const clamped = preserveGraphViewCursor(current, next)
    if (!isJsonObject(current)) return clamped
    const nodes = preserveViewNodes(graphId, comparing)(current['nodes'], isJsonObject(clamped) ? clamped['nodes'] : undefined)
    const boundary = preserveViewNodes(graphId, comparing, true)(current['boundary'], isJsonObject(clamped) ? clamped['boundary'] : undefined)
    if (nodes === undefined && boundary === undefined) return clamped
    return { ...(isJsonObject(clamped) ? clamped : {}), ...(nodes === undefined ? {} : { nodes }),
      ...(boundary === undefined ? {} : { boundary }) }
  }
  const preserveViewGraphs = (comparing = false): Preserve => (current, next) => {
    if (!isJsonObject(current)) return next
    const base: Record<string, Json> = isJsonObject(next) ? { ...next } : {}
    let changed = false
    for (const [graphId, graphView] of Object.entries(current)) {
      if (!survivingGraphs.has(graphId)) continue
      const kept = preserveViewGraph(graphId, comparing)(graphView, base[graphId])
      if (kept !== undefined && kept !== base[graphId]) { base[graphId] = kept; changed = true }
    }
    return changed ? base : next
  }
  const preserveView = (position: ViewShapePos, path: readonly (string | number)[], comparing = false): Preserve => {
    const graphId = path[2] as string
    const id = path[4] as string
    switch (position) {
      case 'graphView': return preserveViewGraph(graphId, comparing)
      case 'nodesMap': return preserveViewNodes(graphId, comparing)
      case 'nodeView': return preserveViewNode(graphId, id, comparing)
      case 'nodePosition': return preservePosition(graphId, id, false, comparing)
      case 'boundaryMap': return preserveViewNodes(graphId, comparing, true)
      case 'boundaryView': return preserveViewNode(graphId, id, comparing, true)
      case 'boundaryPosition': return preservePosition(graphId, id, true, comparing)
      default: return preserveViewGraphs(comparing)
    }
  }
  const ownerSurvives = (key: string): boolean => {
    const owner = parseOccurrenceKey(key)
    let graph = semanticFinal.graphs[semanticFinal.root]
    for (const id of [...owner.instancePath, owner.node]) {
      const node = graph?.nodes[id]
      const body = node === undefined ? undefined : subgraphDefIdOf(node.type)
      if (body === undefined) return false
      graph = semanticFinal.graphs[body]
    }
    return graph !== undefined
  }
  const occurrenceKeys = new Set([
    ...Object.keys(doc.occurrenceTopologies ?? {}),
    ...Object.keys(semanticFinal.occurrenceTopologies ?? {}),
  ])
  const survivingOccurrences = new Set([...occurrenceKeys].filter(ownerSurvives))
  for (const op of ops) {
    let effective: PatchOp = op
    if (op.path.length === 8 && op.path[0] === 'view' && op.path[1] === 'graphs' &&
      op.path[3] === 'nodes' && op.path[5] === 'frame' &&
      (op.path[6] === 'neighbours' || op.path[6] === 'boundaryNeighbours')) {
      // A deliberate move may undo its restoration bookkeeping only while that
      // opening still exists. Close/reopen owns newer records, not edit history.
      const framePath = op.path.slice(0, 6)
      const frame = run.read(framePath)
      if (!isJsonObject(frame) || frame['open'] !== true) continue
      const current = run.read(op.path)
      if (op.op === 'add') {
        if (current !== undefined || !isJsonObject(op.value)) continue
        const position = run.read(['view', 'graphs', op.path[2]!,
          op.path[6] === 'neighbours' ? 'nodes' : 'boundary', op.path[7]!, 'position'])
        if (!jsonSameValue(position, op.value['after'])) continue
        if (frame[op.path[6]] === undefined) {
          effective = { op: 'add', path: op.path.slice(0, 7), value: { [op.path[7]!]: op.value } }
        }
      } else if (!jsonSameValue(current, op.oldValue)) continue
      run.apply(effective)
      applied.push(effective)
      continue
    }
    // A graph removed by this transaction has no surviving allocation scope.
    const graphLeaves = op.path[0] === 'graphs' && op.path.length >= 2 && !survivingGraphs.has(op.path[1] as string)
    // Cursor-shaped path AND number-typed op: a construct literally named
    // 'seq' also matches the path shape, but its value is an object -
    // that case must NOT be skipped here (its remove is a real removal)
    // and falls through to the structural dynamic-subtree handling.
    const isNumericCursorOp =
      !graphLeaves && isAllocationCursor(op.path) &&
      (op.op === 'remove' ? typeof op.oldValue === 'number' : typeof op.value === 'number')
    const dynPos = isNumericCursorOp || graphLeaves ? 'outside' : dynamicShapePosition(op.path)
    let viewPos = isNumericCursorOp || dynPos !== 'outside' ? 'outside' : viewGraphShapePosition(op.path)
    // No preservation for a view graph whose semantic graph is absent
    // from this batch's final membership - the recorded op stands.
    if (viewPos !== 'graphsMap' && !survivingGraphs.has(op.path[2] as string)) viewPos = 'outside'
    let occurrencePos =
      isNumericCursorOp || dynPos !== 'outside' || viewPos !== 'outside'
        ? 'outside'
        : occurrenceTopologyShapePosition(op.path)
    if (occurrencePos === 'topology' && !survivingOccurrences.has(op.path[1] as string)) occurrencePos = 'outside'
    const actorMapPos =
      !graphLeaves && !isNumericCursorOp &&
      dynPos === 'outside' &&
      viewPos === 'outside' &&
      occurrencePos === 'outside' &&
      isActorCursorsMap(op.path)
    if (isNumericCursorOp) {
      const current = run.read(op.path)
      if (op.op === 'remove') continue // a cursor is never un-allocated
      if (typeof current === 'number' && typeof op.value === 'number') {
        if (op.value <= current) continue // rewind or no-op: keep the high-water mark
        // A cursor 'add' whose key already exists (redo after a clamped
        // undo) must re-target as a replace or applyOps would reject it.
        effective = Object.freeze({ op: 'replace', path: op.path, value: op.value, oldValue: current })
      }
    } else if (dynPos !== 'outside' || viewPos !== 'outside' ||
               occurrencePos !== 'outside' || actorMapPos) {
      // Whole-subtree writes embed cursors (dynamic.materialize replaces
      // the entire `dynamic` object; ensureViewGraph's inverse removes a
      // whole view graph, groupSeq included; the first actor allocation
      // adds the whole actorCursors map); clamp them structurally -
      // following the DECLARED shapes only - so undo removes members and
      // groups but never rewinds any cursor.
      const preserveSeqCursors =
        dynPos !== 'outside'
          ? preserverAt[dynPos]
          : occurrencePos === 'topology'
            ? preserveOccurrenceTopologyCursors
            : occurrencePos === 'map'
              ? makePreserveOccurrenceTopologiesMap(survivingOccurrences)
          : actorMapPos
            ? preserveActorCursorsMap
            : preserveView(viewPos, op.path)
      const current = run.read(op.path)
      if (options?.requireRecordedValues) {
        // Normalize allocation cursors and history-free frame navigation before comparing.
        // Other differences still refuse the replay so
        // undo cannot overwrite another actor's edits.
        const recorded = op.op === 'add' ? undefined : (op.oldValue as Json | undefined)
        // A removed frame's navigation is harmless for comparison, but its view leaves with it.
        const compareRecorded = viewPos !== 'outside' ? preserveView(viewPos, op.path, true) : preserveSeqCursors
        const allowed = compareRecorded(current, recorded)
        const holds =
          current === undefined
            ? allowed === undefined
            : allowed !== undefined && jsonSameValue(current, allowed)
        if (!holds) return { doc: run.document() as unknown as WorkflowDocument, applied: Object.freeze(applied), stale: op }
      }
      if (op.op === 'remove') {
        const kept = preserveSeqCursors(current, undefined)
        if (kept !== undefined && current !== undefined) {
          effective = Object.freeze({ op: 'replace', path: op.path, value: kept, oldValue: current })
        }
      } else {
        const clamped = preserveSeqCursors(current, op.value as Json) as Json
        // Existence re-target: after a clamped undo the key may exist
        // where the recorded op says 'add' (and vice versa).
        if (current === undefined) {
          if (clamped !== op.value || op.op !== 'add') {
            effective = Object.freeze({ op: 'add' as const, path: op.path, value: clamped })
          }
        } else if (clamped !== op.value || op.op !== 'replace') {
          effective = Object.freeze({ op: 'replace' as const, path: op.path, value: clamped, oldValue: current })
        }
      }
    } else if (options?.requireRecordedValues) {
      // Semantic precondition (shared mode): the op replays verbatim, so
      // the document must still hold the value the record captured -
      // otherwise this replay would overwrite another actor's edit. Array
      // additions insert before the current element; they do not overwrite it.
      const current = run.read(op.path)
      const index = op.path.at(-1)
      const parent = op.op === 'add' && typeof index === 'number'
        ? run.read(op.path.slice(0, -1)) : undefined
      const holds =
        op.op === 'add'
          ? typeof index === 'number'
            ? Array.isArray(parent) && Number.isSafeInteger(index) && index >= 0 && index <= parent.length
            : current === undefined
          : current !== undefined && jsonSameValue(current, op.oldValue)
      if (!holds) return { doc: run.document() as unknown as WorkflowDocument, applied: Object.freeze(applied), stale: op }
    }
    // Trusted fast path: recorded/clamped ops are owned by construction.
    run.apply(effective)
    applied.push(effective)
  }
  return { doc: run.document() as unknown as WorkflowDocument, applied: Object.freeze(applied) }
}

/** A read path segment that stands for every key at its position. */
const ANY_KEY = Symbol('any key')
type ReadPath = readonly (string | number | typeof ANY_KEY)[]

/**
 * Where `replayHistoryOps(document, ops, { requireRecordedValues: true })`
 * reads the document. A read covers the value at its path, everything below
 * it and every container above it. Two documents that hold the same values
 * at every read replay `ops` alike: the same stale op or none, the same
 * applied ops. Besides each op's own path, replay reads:
 * - for an op in view graph g: every node frame of g, which can turn a
 *   position back into a recorded displacement, and the node types of g,
 *   which say which nodes are frames; a frame neighbour op also reads that
 *   neighbour's position;
 * - for an op on the whole view graph map: every graph;
 * - for an occurrence topology op: the root and every node type, which say
 *   whether the topology's owner survives.
 * Keep this in step with replayHistoryOps.
 */
function historyReplayReads(ops: readonly PatchOp[]): ReadPath[] {
  const reads: ReadPath[] = []
  for (const { path } of ops) {
    reads.push(path)
    if (path[0] === 'view' && path[1] === 'graphs') {
      if (path.length === 2) {
        reads.push(['graphs'])
        continue
      }
      const graphId = path[2]!
      reads.push(['view', 'graphs', graphId, 'nodes', ANY_KEY, 'frame'], ['graphs', graphId, 'nodes', ANY_KEY, 'type'])
      if (path.length === 8 && path[3] === 'nodes' && path[5] === 'frame' &&
        (path[6] === 'neighbours' || path[6] === 'boundaryNeighbours')) {
        reads.push(['view', 'graphs', graphId, path[6] === 'neighbours' ? 'nodes' : 'boundary', path[7]!, 'position'])
      }
    } else if (path[0] === 'occurrenceTopologies') {
      reads.push(['root'], ['graphs', ANY_KEY, 'nodes', ANY_KEY, 'type'])
    }
  }
  return reads
}

/** Whether replaying `ops` reads a location at, above or below any changed path. */
export function historyReplayReadsChange(ops: readonly PatchOp[], changed: readonly DocPath[]): boolean {
  return historyReplayReads(ops).some((read) => changed.some((path) => {
    const length = Math.min(path.length, read.length)
    for (let index = 0; index < length; index++) {
      if (read[index] !== ANY_KEY && read[index] !== path[index]) return false
    }
    return true
  }))
}

/**
 * The paths where two documents hold different values. An array that
 * differs is one changed path, since adding or removing an element moves
 * every later index. Subtrees the documents share are skipped.
 */
export function documentChanges(before: Json | undefined, after: Json | undefined, path: DocPath = [], changes: DocPath[] = []): DocPath[] {
  if (before === after) return changes
  if (isJsonObject(before) && isJsonObject(after)) {
    for (const key of Object.keys(before)) {
      documentChanges(before[key], Object.hasOwn(after, key) ? after[key] : undefined, [...path, key], changes)
    }
    for (const key of Object.keys(after)) if (!Object.hasOwn(before, key)) changes.push([...path, key])
  } else if (!jsonSameValue(before, after)) changes.push(path)
  return changes
}
