/**
 * Blueprint body cache: decoded workflow documents for pack-shipped
 * blueprints, fetched from GET /api/packs/{packId}/blueprints/{id}
 * (backend commit ed5fdf6) and validated ONCE through loadDocument.
 *
 * The endpoint contract makes decode-once-cache-forever safe: the digest
 * in the descriptor is immutable content identity (also the ETag) - bytes
 * for a digest never change, so entries key by digest alone and a changed
 * blueprint arrives as a NEW digest. Bodies are <= 1 MiB by backend cap.
 *
 * Pack blueprint bodies are sha256-addressed, not blake3. The two identity
 * domains must never mix.
 *
 * Only verified bodies are reusable. Concurrent gestures share a failure,
 * but the next gesture retries, even when the descriptor hasn't changed.
 */

import {
  blueprintRepeat,
  deriveBoundarySchema,
  initialValuesOf,
  documentResolver,
  loadDocument,
  type CommandInvocation,
  type Diagnostic,
  type Json,
  type NodeSchema,
  type PackBlueprintDescriptor,
  type SchemaResolver,
  type WorkflowDocument,
} from '@dinkster/core'
import type { BlueprintFailure, DinksterConnection, LibraryRecord } from '@dinkster/client'
import { appDiagnostic } from './locale.js'
import { packSource, placeBlueprint } from './blueprint-search.js'

/** Decoded documents are small; 64 cached bodies is plenty for a session. */
const BODY_CACHE_MAX = 64

type LoadResult = { document: WorkflowDocument } | { failure: BlueprintFailure }

export class BlueprintBodyCache {
  /** digest -> entry; insertion order doubles as eviction age order. */
  private readonly entries = new Map<string, Promise<LoadResult>>()

  load(
    connection: Pick<DinksterConnection, 'fetchBlueprintBody'>,
    packId: string,
    blueprintId: string,
    digest: string,
    onFailure?: (cause: BlueprintFailure) => void,
  ): Promise<WorkflowDocument | undefined> {
    return this.loadWith(digest, report => connection.fetchBlueprintBody(packId, blueprintId, digest, report), onFailure)
  }

  /**
   * The same cache for a body fetched another way, such as a saved
   * blueprint read from the library by its blake3 digest. Pack digests are
   * sha256-prefixed, so the two never share a key.
   */
  async loadWith(
    digest: string,
    fetchBody: (report: (cause: BlueprintFailure) => void) => Promise<WorkflowDocument | undefined>,
    onFailure?: (cause: BlueprintFailure) => void,
  ): Promise<WorkflowDocument | undefined> {
    let promise = this.entries.get(digest)
    if (!promise) {
      let failure: BlueprintFailure = 'transport'
      promise = fetchBody(cause => { failure = cause })
        .then(document => document ? { document } : { failure }, () => ({ failure }))
      this.entries.set(digest, promise)
      this.evict()
    }
    const result = await promise
    if ('document' in result) return result.document
    if (this.entries.get(digest) === promise) this.entries.delete(digest)
    onFailure?.(result.failure)
    return undefined
  }

  private evict(): void {
    while (this.entries.size > BODY_CACHE_MAX) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) return
      this.entries.delete(oldest)
    }
  }
}

export function blueprintSchema(body: WorkflowDocument, base: SchemaResolver): NodeSchema | undefined {
  const repeat = blueprintRepeat(body)
  const root = body.graphs[body.root]
  if (!root || repeat === null) return undefined
  return deriveBoundarySchema(root, documentResolver(body, base), repeat?.region).schema
}

/**
 * Outcome of a delayed blueprint insertion. Everything except 'inserted'
 * commits NOTHING. 'no-body' and 'materialize-failed' are user-visible
 * failures of a live gesture and worth surfacing; the stale-* refusals
 * mean ownership moved during the fetch (the gesture's coordinates and
 * link-drop context no longer apply anywhere) and stay silent.
 */
export type BlueprintInsertOutcome =
  | 'inserted'
  | 'rejected'
  | 'no-body'
  | 'stale-tab'
  | 'stale-graph'
  | 'stale-owner'
  | 'graph-missing'
  | 'materialize-failed'

/**
 * The delayed half of a blueprint insertion, with invocation-time
 * ownership held across the body fetch. The caller captures the owner before
 * the await - the exact Tab object (identity, never id:
 * a same-id replacement must not inherit the gesture) and the graph the
 * gesture happened in (its world position and link-drop context are
 * meaningful only there) - and supplies owner-scoped probes that are
 * evaluated only AFTER the fetch resolves. Ownership is checked before
 * payload: a failed fetch for a dead owner is a dead owner, and no probe
 * below runs against a replacement.
 *
 * On success the import + node.add (+ link-drop connect) commit as ONE
 * batch against the owner document AS OF NOW - ids allocate against the
 * exact revision the batch dispatches into, same turn, per
 * materializeBlueprint's contract.
 */
export const insertBlueprintIntoTab = async (p: {
  readonly packBlueprint?: { packId: string; descriptor: PackBlueprintDescriptor }
  readonly savedSource?: string
  /** The body fetch (digest-cached) - the await ownership must survive. */
  readonly loadBody: () => Promise<WorkflowDocument | undefined>
  /** Graph the gesture happened in, captured BEFORE the fetch. */
  readonly graphId: string
  readonly instancePath?: readonly string[]
  /** Visible graph owning navigation when the destination is an inline body. */
  readonly navigationGraphId?: string
  /** Insertion position in that graph's world coordinates (pre-rounded). */
  readonly position: { readonly x: number; readonly y: number }
  /** Whether the EXACT invoking Tab object is still open. */
  readonly tabStillOpen: () => boolean
  /** The invoking tab's current graph id (owner-scoped, not active-tab). */
  readonly currentGraphId: () => string
  /**
   * Whether the graph INCARNATION the gesture happened in is still the one
   * in the document. Graph ids are reusable (an undo of an import frees
   * 'g<n>' for the next import to re-key onto), so id equality alone
   * cannot prove ownership - the caller watches the owner document during
   * the fetch and latches false if the captured graph is ever absent; a
   * later same-id recreation must not inherit the gesture.
   */
  readonly graphStillOwned: () => boolean
  /** Backend, schema registry, and frozen state still match click-time ownership. */
  readonly ownerStillCurrent: () => boolean
  /** The invoking tab's document at commit time. */
  readonly doc: () => WorkflowDocument
  /** Session-owned prediction for the next node id in the captured graph. */
  readonly predictedNodeId: () => string | undefined
  /**
   * The invoking tab's registry resolver at commit time - the OWNER's,
   * never the active tab's (the user may have switched tabs during the
   * fetch). Undefined while schemas are still loading: the insert still
   * commits, it just carries no widget defaults.
   */
  readonly resolveType: () => ((type: string) => NodeSchema | undefined) | undefined
  /** Link-drop connections; empty for plain insertion, undefined to refuse an incompatible pick. */
  readonly connect: (nodeId: string, schema: NodeSchema | undefined) => readonly CommandInvocation[] | undefined
  /** Owner-routed dispatch (dispatchTo the invoking tab); true on ok. */
  readonly dispatch: (invocation: CommandInvocation) => boolean | Promise<boolean>
  /** Called with the new node id after an ok commit. */
  readonly onInserted: (nodeId: string) => void
}): Promise<BlueprintInsertOutcome> => {
  const body = await p.loadBody()
  // Ownership BEFORE payload checks (the AP6 discipline).
  if (!p.tabStillOpen()) return 'stale-tab'
  if (!p.graphStillOwned() || p.currentGraphId() !== (p.navigationGraphId ?? p.graphId)) return 'stale-graph'
  if (!p.ownerStillCurrent()) return 'stale-owner'
  if (!body) return 'no-body'
  const doc = p.doc()
  const def = doc.graphs[p.graphId]
  if (!def) return 'graph-missing'
  const expectedId = p.predictedNodeId()
  if (expectedId === undefined) return 'graph-missing'
  // Materialize against the document AS OF NOW (it may have changed during
  // the fetch); fresh definition ids allocate against this exact revision.
  const m = placeBlueprint(doc, body, p.packBlueprint
    ? packSource(p.packBlueprint.packId, p.packBlueprint.descriptor) : p.savedSource)
  if (!m.ok) return 'materialize-failed'
  // Resolve in the blueprint's namespace before importing its fresh definitions.
  const resolveType = p.resolveType()
  const schema = resolveType && blueprintSchema(body, resolveType)
  const values = schema ? (initialValuesOf(schema) as Record<string, Json>) : {}
  const repeat = m.repeat
  if (repeat?.region.countPort !== undefined && repeat.count !== undefined) values[repeat.region.countPort] = repeat.count
  const replaced = p.packBlueprint?.descriptor.replaces
  const declaration = replaced && resolveType?.(replaced)
  const profileType = declaration && declaration.pack === p.packBlueprint?.packId &&
    (declaration.modelProfiles?.length || declaration.presets?.length)
    ? replaced : undefined
  const connect = p.connect(expectedId, schema)
  if (connect === undefined) return 'rejected'
  const ok = await p.dispatch({
    command: 'batch',
    params: {
      invocations: [
        {
          command: 'subgraph.import',
          params: { graphs: m.graphs, view: m.view } as unknown as Json,
        },
        {
          command: 'node.add',
          params: {
            graphId: p.graphId,
            type: `#${m.rootId}`,
            ...(repeat && { region: repeat.region }),
            ...(repeat?.wiring && { repeatWiring: repeat.wiring, instancePath: p.instancePath ?? [] }),
            ...(profileType ? { profileType } : {}),
            position: { x: p.position.x, y: p.position.y },
            values,
          },
        },
        ...connect,
      ],
    } as unknown as Json,
  })
  if (!ok) return 'rejected'
  p.onInserted(expectedId)
  return 'inserted'
}

/**
 * The Problems diagnostic for a delayed insertion outcome, or undefined
 * when nothing should surface: stale-* refusals are silent by design (the
 * user already moved on; the gesture's coordinates apply nowhere), and
 * 'rejected' mirrors the synchronous palette path, where a rejected commit
 * is not a Problems event.
 */
export const blueprintFailureDiagnostic = (
  outcome: BlueprintInsertOutcome,
  blueprintName: string,
  /** The pack it ships in; undefined for a blueprint saved in this project. */
  packId: string | undefined,
  cause?: BlueprintFailure,
  actionScope?: string,
): Diagnostic | undefined => {
  if (outcome === 'no-body') {
    if (packId && cause !== undefined) {
      const reason = typeof cause === 'number' ? 'http' : cause
      return appDiagnostic('error', actionScope ? 'action' : 'import', 'blueprint.loadFailed', `diagnostic.blueprint.${reason}`,
        { name: blueprintName, pack: packId, status: cause }, { data: actionScope ? { cause, actionScope } : { cause } })
    }
    return appDiagnostic('error', 'import', 'blueprint.loadFailed', packId === undefined
      ? 'diagnostic.blueprintLibraryLoadFailed' : 'diagnostic.blueprintPackLoadFailed',
      { name: blueprintName, pack: packId ?? '' })
  }
  if (outcome === 'materialize-failed') {
    return appDiagnostic('error', 'import', 'blueprint.insertFailed', 'diagnostic.blueprintInsertFailed', { name: blueprintName })
  }
  return undefined
}

/** One saved blueprint of this project, with its body once it has loaded. */
export interface SavedBlueprint {
  readonly record: LibraryRecord
  readonly document?: WorkflowDocument
}

/** A saved blueprint body: library bytes by digest, validated like a pack body. */
export const fetchSavedBlueprintBody = async (
  connection: Pick<DinksterConnection, 'fetchAssetText'>,
  digest: string,
): Promise<WorkflowDocument | undefined> => {
  const text = await connection.fetchAssetText(digest)
  if (text === undefined) return undefined
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return undefined
  }
  const loaded = loadDocument(raw)
  const root = loaded.document?.graphs[loaded.document.root]
  return root?.boundary !== undefined ? loaded.document : undefined
}

/**
 * The open project's saved blueprints, newest first, each with its body
 * when it loads (a body that fails to load leaves the record listed
 * without one, so it can still be renamed or removed).
 */
export async function listSavedBlueprints(
  connection: Pick<DinksterConnection, 'listLibrary' | 'fetchAssetText'>,
  bodies: BlueprintBodyCache,
  scope: string,
  label: string,
  project: string,
): Promise<readonly SavedBlueprint[]> {
  const records: LibraryRecord[] = []
  let cursor: string | undefined
  do {
    const page = await connection.listLibrary({ scope, label, project, limit: 200, ...(cursor === undefined ? {} : { cursor }) })
    records.push(...page.records)
    cursor = page.cursor
  } while (cursor !== undefined)
  return Promise.all(records.map(async (record) => {
    const document = await bodies.loadWith(record.digest, () => fetchSavedBlueprintBody(connection, record.digest))
    return document === undefined ? { record } : { record, document }
  }))
}
