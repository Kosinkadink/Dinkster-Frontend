import {
  CORE_VIRTUAL_NODE_KINDS, coreCommandRegistry, createTransactionBuilder, diag, diagnosticBlocksExecution,
  attachReplacementRules, detectFormat, documentNeedsReplacementRules, importLitegraph, loadDocument,
  resolvePreviewPolicy, t, type JsonObject,
  type CommandInvocation, type CompileResult, type Diagnostic, type ExecutionScope, type Json, type LookupAnswerState,
} from '@dinkster/core'
import { EngineNotReadyError, ExecutionRequestError, RequestFailure, requestWithDeadline, type DinksterConnection, type LookupCall } from '@dinkster/client'
import { load3dKind, webcamKind } from '@dinkster/widgets'
import { fileFactAnswer } from './file-fact-answer.js'
import { importTranslations } from './import-translations.js'
import { planBlueprintReplacements } from './blueprint-replacements.js'
import { workflowReplacements } from './workflow-replacements.js'
import { prepareWorkflow, queueCaptureTargets, virtualResolver, workflowCompileInput } from './workflow-preparation.js'

function savedWorkflowSchemas(connection: DinksterConnection, ifNoneMatch?: string) {
  // Match managed startup's readiness budget; fetchSchemas bounds each read separately.
  return requestWithDeadline(async signal => {
    for (;;) {
      signal.throwIfAborted()
      try { return await connection.fetchSchemas({ signal, ifNoneMatch }) }
      catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof EngineNotReadyError) || error.state !== 'starting') throw error
      }
      // Only catalog reads wait for startup. No submitted work enters this loop.
      await new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(signal.reason) }
        const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, 250)
        signal.addEventListener('abort', abort, { once: true })
        if (signal.aborted) abort()
      })
    }
  }, 'Engine did not finish starting within 10 minutes.', connection.assetAuthority.principalSignal, 600_000)
}

export async function prepareSavedWorkflow(connection: DinksterConnection, raw: unknown, scope: ExecutionScope): Promise<CompileResult> {
  const principal = connection.assetAuthority.principalSignal
  const format = detectFormat(raw)
  const legacy = format === 'litegraph-workflow' || format === 'comfy-api-prompt'
  if (format === 'unknown' || (format === 'dinkster-workflow' && Array.isArray((raw as JsonObject).nodes) && 'links' in (raw as JsonObject))) {
    return { ok: false, diagnostics: [diag('error', 'import', 'workflow.format', t('diagnostic.savedFormat'))] }
  }
  const native = legacy ? undefined : loadDocument(raw)
  if (native && !native.document) return { ok: false, diagnostics: native.diagnostics }
  const registry = await savedWorkflowSchemas(connection)
  const { replacements } = registry
  const decoded = replacements && (!native?.document || documentNeedsReplacementRules(native.document, replacements.sources, registry.schemas))
    ? await connection.fetchReplacementRules(replacements.hash) : undefined
  const schemas = decoded ? attachReplacementRules(registry.schemas, decoded) : registry.schemas
  // Registry suggestions describe uninstalled packs. Only the selected engine can supply executable rules.
  const loaded = native ?? importLitegraph(raw as JsonObject, Object.assign((type: string) => schemas.get(type), registry.resolve),
    undefined, importTranslations(registry, schemas), schemas.values())
  let document = loaded.document
  const diagnostics: Diagnostic[] = [...(decoded?.diagnostics ?? []), ...loaded.diagnostics]
  if (!document) return { ok: false, diagnostics }
  if (legacy) {
    for (const graph of Object.values(document.graphs)) {
      for (const node of Object.values(graph.nodes)) {
        if (node.ext?.['importer.unknownWidgetValues'] || node.ext?.['importer.excessWidgetValues']) {
          diagnostics.push(diag('error', 'import', 'workflow.unmappedInputs',
            t('diagnostic.savedUnmapped', { node: node.id, type: node.type }),
            { refs: [{ graphId: graph.id, nodeId: node.id }] }))
        }
      }
    }
    if (diagnostics.some(entry => entry.severity === 'warning' || entry.code === 'import.subgraphs.duplicateDelivery')) {
      diagnostics.push(diag('error', 'import', 'workflow.review', t('diagnostic.savedReview')))
    }
    if (diagnostics.some(diagnosticBlocksExecution)) return { ok: false, diagnostics }
  }
  const plan = workflowReplacements({ document, schemas, safeOnly: true, extraRules: [],
    ...(registry.replacements ? { sources: registry.replacements.sources } : {}),
    typeDisplayNames: registry.resolve.typeDisplayNames, typeAcceptance: registry.resolve.typeAcceptance?.() })
  const tx = createTransactionBuilder(document)
  const apply = (replacement: { diagnostics: readonly Diagnostic[]; invocation: CommandInvocation | undefined }) => {
    diagnostics.push(...replacement.diagnostics)
    if (!replacement.invocation) return
    const { command, params } = replacement.invocation
    diagnostics.push(...coreCommandRegistry().get(command)!.run(tx.current, params, tx,
      { kind: 'initial', schemaResolverFor: () => registry.resolve }))
  }
  apply(plan)
  apply(await planBlueprintReplacements(tx.current, registry, connection))
  document = tx.current
  if (diagnostics.some(diagnosticBlocksExecution)) return { ok: false, diagnostics }
  const resolve = virtualResolver(registry.resolve, new Map(CORE_VIRTUAL_NODE_KINDS.map(kind => [kind.id, kind])))
  const files = new Map<string, ReturnType<typeof fileFactAnswer>['facts']>()
  const pendingFiles = new Set<string>()
  const pendingCalls = new Map<string, LookupCall>()
  const rolls = new Map<string, number>()
  const input = workflowCompileInput(registry, {
    document, revision: 0, scope, resolve, connection: connection.id,
    pickCandidate: ({ graph, selector, count }) => {
      const key = JSON.stringify([graph, selector])
      if (!rolls.has(key)) rolls.set(key, Math.random())
      return Math.floor(rolls.get(key)! * count)
    },
    lookupAnswers: (lookup, args, nodeType) => {
      const call = { function: lookup, args }
      const held = connection.lookups.entry(call)
      if (!held && nodeType) pendingCalls.set(JSON.stringify(call), { ...call, nodeType, node: nodeType })
      return held as LookupAnswerState | undefined
    },
    fileFacts: digest => {
      if (!files.has(digest)) pendingFiles.add(digest)
      return files.get(digest)
    },
  })
  // Each answer can expose another field. Never use the provisional artifact to submit.
  for (let pass = 0; pass < 32; pass++) {
    principal.throwIfAborted()
    const result = prepareWorkflow(input)
    if (!pendingCalls.size && !pendingFiles.size) {
      if (!result.ok) return { ok: false, diagnostics: [...diagnostics, ...result.diagnostics] }
      const { artifact } = result
      for (const problem of artifact.diagnostics) {
        diagnostics.push(problem.code === 'automatic.tapDefault' ? { ...problem, severity: 'error' } : problem)
      }
      const cameras = queueCaptureTargets(document, resolve, artifact, webcamKind.type).filter(({ node, input }) => {
        const capture = input.widget?.reads?.capture_on_queue
        return capture && node.inputs[capture] === true
      })
      const models = queueCaptureTargets(document, resolve, artifact, load3dKind.type)
        .filter(({ input }) => !Object.keys(input.widget?.writes ?? {}).length)
      for (const { occurrence, runtimeId } of [...cameras, ...models]) {
        diagnostics.push(diag('error', 'compile', 'workflow.captureRequired',
          t('diagnostic.savedCapture', { node: runtimeId }), { anchor: { occurrence } }))
      }
      if (diagnostics.some(diagnosticBlocksExecution)) return { ok: false, diagnostics }
      return { ok: true, artifact: { ...artifact, diagnostics } }
    }
    for (const digest of pendingFiles) {
      const { facts, source } = fileFactAnswer(digest, await connection.fetchAssetMetadata(digest, { signal: principal }))
      if (source.factsError || source.factsErrorCode) throw new Error(`Cannot resolve file facts for ${digest}`)
      files.set(digest, facts)
    }
    for (const call of pendingCalls.values()) {
      const answer = await connection.lookups.request(call)
      if (answer.state !== 'ready') throw new Error(`Cannot resolve ${call.nodeType} lookup ${call.function}: ${answer.state}`)
    }
    pendingCalls.clear()
    pendingFiles.clear()
  }
  throw new Error('Workflow facts did not settle. Review dynamic inputs in the editor.')
}

export async function savedWorkflow(connection: DinksterConnection, raw: unknown, scope: ExecutionScope,
  workflowName: string, action: 'check' | 'run', jobId: string) {
  const principal = connection.assetAuthority.principalSignal
  const result = await prepareSavedWorkflow(connection, raw, scope)
  if (!result.ok) return result
  const { artifact } = result
  const options = { workflowName, previews: resolvePreviewPolicy(artifact.snapshot, artifact.provenance, 'off') }
  const summary = { semanticHash: artifact.semanticHash, schemaHash: artifact.schemaHash, scope,
    choices: artifact.choices, listCountChoices: artifact.listCountChoices, diagnostics: artifact.diagnostics }
  await savedWorkflowSchemas(connection, connection.schemasEtag)
  principal.throwIfAborted()
  if (action === 'check') return { ...summary, ...await connection.checkWorkflow(artifact, options) }
  let jobRef: string | undefined
  try {
    const submitted = await connection.submit(artifact, options)
    if (!submitted.ok) return { ...summary, ...submitted }
    jobRef = submitted.jobRef
  } catch (error) {
    if (!(error instanceof RequestFailure) || error.status !== undefined) throw error
    // A lost POST response is ambiguous. Reconcile this unique key, never POST twice.
  }
  const deadline = Date.now() + 24 * 60 * 60 * 1000
  let misses = 0
  while (Date.now() < deadline && misses < 6) {
    let job
    try {
      job = await connection.fetchJob(jobId)
      if (!job) {
        const run = await connection.recordedJob(jobId, jobRef)
        if (run) return { ...summary, ok: run.state === 'completed', jobId, jobRef: run.jobRef,
          state: run.state, error: run.error, nodeReceipts: run.nodeReceipts, outputsRetained: false }
      }
    } catch (error) {
      if (error instanceof ExecutionRequestError && error.status < 500)
        return { ...summary, ok: false, jobId, jobRef, state: 'unknown', diagnostics: [error.diagnostic] }
      if (!(error instanceof RequestFailure || error instanceof ExecutionRequestError)) throw error
    }
    if (job) {
      if (jobRef && job.jobRef !== jobRef) throw new Error(`Job reference changed for ${jobId}`)
      if (typeof job.jobRef === 'string') jobRef = job.jobRef
      if (job.state !== 'queued' && job.state !== 'running') return {
        ...summary, ok: job.state === 'completed', jobId, jobRef, state: job.state, outputs: job.outputs,
        artifacts: job.artifacts, error: job.error, executed: job.executed, cached: job.cached, automaticValues: job.automaticValues,
      }
      misses = 0
    } else misses++
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  return { ...summary, ok: false, jobId, jobRef, state: 'unknown', diagnostics: [diag('error', 'runtime',
    'workflow.detached', t('diagnostic.savedDetached'))] }
}
