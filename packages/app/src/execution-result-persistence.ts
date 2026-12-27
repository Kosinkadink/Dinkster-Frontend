import {
  canonicalJson,
  projectWorkspaceCompileArtifact,
  sha256Hex,
  type CompileArtifact,
  type ConnectionId,
  type ExecutionRef,
  type SelectorChoice,
  type WorkspaceCompileArtifact,
} from '@dinkster/core'
import type { ExecutionState, ExecutionSubmitter } from '@dinkster/client'
import { scopedStorageKey } from './projects.js'

export const EXECUTION_RESULTS_STORAGE_KEY = 'dinkster.executionResults'
export const MAX_PERSISTED_EXECUTION_RESULTS = 40
export const MAX_PERSISTED_EXECUTION_BYTES = 1_000_000

export interface ExecutionResultBackendIdentity {
  readonly connection: ConnectionId
  readonly baseUrl: string
  readonly clientId: string
  readonly serverVersion: string
  readonly schemaWire: number
}

export interface PersistedCompileProof {
  readonly revision: number
  readonly semanticHash: string
  readonly scope: CompileArtifact['scope']
  readonly connection: ConnectionId
  readonly schemaHash: string
  readonly digest: string
  readonly choices?: readonly SelectorChoice[]
  readonly executionBypass?: readonly string[]
  readonly listCountChoices?: CompileArtifact['listCountChoices']
}

export interface PersistedExecutionResult {
  readonly backend: ExecutionResultBackendIdentity
  readonly ref: ExecutionRef
  readonly jobRef: string
  readonly sourceDocument: string
  readonly proof: PersistedCompileProof
  readonly nodes: Readonly<Record<string, {
    readonly outputs?: Readonly<Record<string, { readonly typeId: string; readonly inline?: boolean }>>
  }>>
  readonly submittedBy?: ExecutionSubmitter
  readonly queuedAt: number
  readonly endedAt: number
}

interface ExecutionResultsEnvelope {
  readonly v: 1
  readonly results: readonly PersistedExecutionResult[]
}

export const executionResultsKey = (): string => scopedStorageKey(EXECUTION_RESULTS_STORAGE_KEY)
const record = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const string = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const bytesOf = (value: string): number => new TextEncoder().encode(value).byteLength

export const validExecutionBypass = (value: unknown): boolean => value === undefined || Array.isArray(value) && value.every(string)
export const validListCountChoices = (value: unknown): boolean => value === undefined || record(value) &&
  Object.values(value).every(counts => record(counts) && Object.values(counts).every(count =>
    typeof count === 'number' && Number.isSafeInteger(count) && count >= 0))

// The live job lists target descriptors, but intermediate outputs are only
// announced on the event stream. Remember their addresses, not their values.
const persistedNodes = (nodes: ExecutionState['nodes']): PersistedExecutionResult['nodes'] =>
  Object.fromEntries(Object.entries(nodes).flatMap(([runtimeId, progress]) => {
    if (progress.state !== 'done' && progress.state !== 'cached') return []
    const outputs = Object.fromEntries(Object.entries(progress.outputs ?? {}).map(([id, summary]) => [
      id, { typeId: summary.typeId, ...(summary.value === undefined ? {} : { inline: true }) },
    ]))
    return [[runtimeId, { outputs }]]
  }))

function compactProof(proof: Omit<PersistedCompileProof, 'digest'>): PersistedCompileProof {
  const { revision, semanticHash, scope, connection, schemaHash, choices, listCountChoices } = proof
  return {
    revision, semanticHash, scope, connection, schemaHash,
    ...(choices === undefined ? {} : { choices }),
    ...(proof.executionBypass === undefined ? {} : { executionBypass: proof.executionBypass }),
    ...(listCountChoices === undefined ? {} : { listCountChoices }),
    digest: sha256Hex(canonicalJson(proof)),
  }
}

const proofs = new WeakMap<CompileArtifact, PersistedCompileProof>()

export function persistedCompileProof(artifact: CompileArtifact): PersistedCompileProof {
  const cached = proofs.get(artifact)
  if (cached !== undefined) return cached
  const projected: WorkspaceCompileArtifact = projectWorkspaceCompileArtifact(artifact)
  const proof = {
    revision: projected.revision,
    semanticHash: projected.semanticHash,
    scope: projected.scope,
    connection: projected.connection,
    schemaHash: projected.schemaHash,
    prompt: projected.prompt,
    ...(projected.dinksterGraph === undefined ? {} : { dinksterGraph: projected.dinksterGraph }),
    ...(projected.dinksterTargets === undefined ? {} : { dinksterTargets: projected.dinksterTargets }),
    ...(projected.partialTargets === undefined ? {} : { partialTargets: projected.partialTargets }),
    provenance: projected.provenance,
    ...(projected.executionBypass === undefined ? {} : { executionBypass: projected.executionBypass }),
    ...(projected.choices === undefined ? {} : { choices: projected.choices }),
    ...(projected.listCountChoices === undefined ? {} : { listCountChoices: projected.listCountChoices }),
  }
  const compact = compactProof(proof)
  proofs.set(artifact, compact)
  return compact
}

function decodeResult(value: unknown): PersistedExecutionResult | undefined {
  if (!record(value) || !record(value['backend']) || !record(value['ref']) || !record(value['proof']) ||
    !record(value['nodes']) ||
    !string(value['jobRef']) || !string(value['sourceDocument']) ||
    !finite(value['queuedAt']) || !finite(value['endedAt'])) return undefined
  const backend = value['backend']
  const ref = value['ref']
  const proof = value['proof']
  const submittedBy = value['submittedBy']
  if (!string(backend['connection']) || !string(backend['clientId']) ||
    typeof backend['baseUrl'] !== 'string' || !string(backend['serverVersion']) ||
    !Number.isSafeInteger(backend['schemaWire']) ||
    !string(ref['connection']) || !string(ref['prompt']) ||
    !Number.isSafeInteger(proof['revision']) || !string(proof['semanticHash']) ||
    !string(proof['connection']) || !string(proof['schemaHash']) ||
    !record(proof['scope']) || !validListCountChoices(proof['listCountChoices']) || !validExecutionBypass(proof['executionBypass']) ||
    !record(submittedBy) || !string(submittedBy['principalId']) ||
    (submittedBy['kind'] !== 'human' && submittedBy['kind'] !== 'agent')) return undefined
  const result = value as unknown as PersistedExecutionResult
  if (string(proof['digest'])) return result
  if (!record(proof['prompt']) || !record(proof['provenance'])) return undefined
  return { ...result, proof: compactProof(result.proof) }
}

function readEnvelope(): ExecutionResultsEnvelope {
  try {
    const raw = globalThis.localStorage?.getItem(executionResultsKey())
    if (raw === null || raw === undefined || bytesOf(raw) > MAX_PERSISTED_EXECUTION_BYTES) return { v: 1, results: [] }
    const parsed: unknown = JSON.parse(raw)
    if (!record(parsed) || parsed['v'] !== 1 || !Array.isArray(parsed['results'])) return { v: 1, results: [] }
    return { v: 1, results: parsed['results'].flatMap((value) => {
      const decoded = decodeResult(value)
      return decoded === undefined ? [] : [decoded]
    }) }
  } catch {
    return { v: 1, results: [] }
  }
}

function writeResults(results: readonly PersistedExecutionResult[]): void {
  const bounded = [...results]
    .sort((left, right) => right.endedAt - left.endedAt)
    .filter(result => bytesOf(JSON.stringify({ v: 1, results: [result] })) <= MAX_PERSISTED_EXECUTION_BYTES)
    .slice(0, MAX_PERSISTED_EXECUTION_RESULTS)
  while (bounded.length > 0) {
    const raw = JSON.stringify({ v: 1, results: bounded } satisfies ExecutionResultsEnvelope)
    if (bytesOf(raw) <= MAX_PERSISTED_EXECUTION_BYTES) {
      try {
        globalThis.localStorage?.setItem(executionResultsKey(), raw)
        return
      } catch {
        // Quota may be shared with other project state; evict oldest first.
        if (bounded.length === 1) return
      }
    }
    bounded.pop()
  }
  try {
    globalThis.localStorage?.removeItem(executionResultsKey())
  } catch {
    // Browser storage is advisory.
  }
}

export function saveExecutionResult(
  execution: ExecutionState,
  backend: ExecutionResultBackendIdentity,
): void {
  if (execution.restored || execution.status !== 'completed' || execution.artifact === undefined ||
    execution.jobRef === undefined || execution.sourceDocument === undefined ||
    execution.submittedBy === undefined || execution.endedAt === undefined) return
  const result: PersistedExecutionResult = {
    backend,
    ref: execution.ref,
    jobRef: execution.jobRef,
    sourceDocument: execution.sourceDocument,
    proof: persistedCompileProof(execution.artifact),
    nodes: persistedNodes(execution.nodes),
    submittedBy: execution.submittedBy,
    queuedAt: execution.queuedAt,
    endedAt: execution.endedAt,
  }
  const previous = readEnvelope().results.filter((candidate) =>
    candidate.backend.connection !== backend.connection || candidate.ref.prompt !== execution.ref.prompt)
  writeResults([result, ...previous])
}

export function loadExecutionResults(backend: ExecutionResultBackendIdentity): readonly PersistedExecutionResult[] {
  const results = readEnvelope().results
  const matches = (result: PersistedExecutionResult): boolean =>
    result.backend.connection === backend.connection &&
    result.backend.baseUrl === backend.baseUrl &&
    result.backend.clientId === backend.clientId &&
    result.backend.serverVersion === backend.serverVersion &&
    result.backend.schemaWire === backend.schemaWire
  const staleIdentity = results.some((result) =>
    result.backend.connection === backend.connection && !matches(result))
  if (staleIdentity) writeResults(results.filter((result) =>
    result.backend.connection !== backend.connection || matches(result)))
  return results.filter(matches)
}

export function removeExecutionResult(result: PersistedExecutionResult): void {
  writeResults(readEnvelope().results.filter((candidate) =>
    candidate.backend.connection !== result.backend.connection || candidate.ref.prompt !== result.ref.prompt))
}

export function clearExecutionResultJobRef(connection: ConnectionId, jobRef: string): void {
  writeResults(readEnvelope().results.filter((result) =>
    result.backend.connection !== connection || result.jobRef !== jobRef))
}

export function clearExecutionResults(connection?: ConnectionId): void {
  if (connection === undefined) writeResults([])
  else writeResults(readEnvelope().results.filter((result) => result.backend.connection !== connection))
}
