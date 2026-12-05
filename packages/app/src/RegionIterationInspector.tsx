import { createEffect, createMemo, createSignal, onCleanup, Show } from 'solid-js'
import type { DinksterValuesClient, ExecutionState, ValuePeekResult } from '@dinkster/client'
import { buildGraphConnectivity, elabOutputsOf, elaborateInterface, typeExprFromTypeId, typeProblemWords, type NodeSchema, type Occurrence, type TypeDisplayNames, type WorkflowDocument } from '@dinkster/core'
import { useAppMessage } from './locale.js'
import { resolveNodeOccurrence } from './problem-display.js'
import { regionIterationInventory, regionValuePresentation, type RegionIteration, type RegionIterationNode } from './region-iteration.js'
import { ProductEmptyState } from './ProductSurfaces.js'
import { ProductProgress, ProductSelect } from '@dinkster/ui'

export function RegionIterationInspector(props: {
  readonly execution: ExecutionState
  readonly regionOccurrence: Occurrence
  readonly document: WorkflowDocument
  readonly resolveSchema: (type: string) => NodeSchema | undefined
  readonly typeDisplayNames?: TypeDisplayNames | undefined
  readonly values: DinksterValuesClient | undefined
}) {
  const message = useAppMessage()
  const inventory = createMemo(() => regionIterationInventory(props.execution, props.regionOccurrence))
  const [iterationKey, setIterationKey] = createSignal('')
  const [runtimeId, setRuntimeId] = createSignal('')
  const [outputId, setOutputId] = createSignal('')
  const [loading, setLoading] = createSignal(false)
  const [result, setResult] = createSignal(undefined as ValuePeekResult | undefined)
  const resultView = createMemo(() => {
    const current = result()
    return current === undefined ? undefined : regionValuePresentation(current)
  })

  const iteration = createMemo(() => {
    const list = inventory()?.iterations ?? []
    return list.find((entry) => entry.key === iterationKey()) ?? list[0]
  })
  const node = createMemo(() => {
    const list = iteration()?.nodes ?? []
    return list.find((entry) => entry.runtimeId === runtimeId())
      ?? list.find((entry) => entry.outputIds.length > 0)
      ?? list[0]
  })
  const selectedOutput = createMemo(() => {
    const list = node()?.outputIds ?? []
    return list.includes(outputId()) ? outputId() : list[0]
  })

  createEffect(() => {
    const selected = iteration()
    if (selected !== undefined && selected.key !== iterationKey()) setIterationKey(selected.key)
  })
  createEffect(() => {
    const selected = node()
    if (selected !== undefined && selected.runtimeId !== runtimeId()) setRuntimeId(selected.runtimeId)
  })
  createEffect(() => {
    const selected = selectedOutput()
    if (selected !== undefined && selected !== outputId()) setOutputId(selected)
  })

  createEffect(() => {
    const currentNode = node()
    const currentOutput = selectedOutput()
    const values = props.values
    setResult(undefined)
    if (currentNode === undefined || currentOutput === undefined || values === undefined) {
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    void values.peek({
      jobId: props.execution.ref.prompt,
      nodeId: currentNode.runtimeId,
      outputId: currentOutput,
    }, { signal: controller.signal }).then((next) => {
      if (controller.signal.aborted) return
      setResult(next)
      setLoading(false)
    })
    onCleanup(() => controller.abort())
  })

  const nodeLabel = (entry: RegionIterationNode): string => {
    const resolved = resolveNodeOccurrence(props.document, entry.occurrence)
    const stored = resolved === undefined ? undefined : props.document.graphs[resolved.graphId]?.nodes[resolved.nodeId]
    return stored?.title ?? (stored === undefined ? undefined : props.resolveSchema(stored.type)?.displayName) ?? message('regionInspector.nodeLabel')
  }
  const selectedNode = createMemo(() => {
    const current = node()
    return current === undefined ? undefined : resolveNodeOccurrence(props.document, current.occurrence)
  })
  const outputLabel = (id: string): string => {
    const resolved = selectedNode()
    const graph = resolved === undefined ? undefined : props.document.graphs[resolved.graphId]
    const stored = resolved === undefined ? undefined : graph?.nodes[resolved.nodeId]
    const schema = stored === undefined ? undefined : props.resolveSchema(stored.type)
    const output = graph === undefined || stored === undefined || schema === undefined ? undefined
      : elabOutputsOf(elaborateInterface(schema, stored, buildGraphConnectivity(graph)(stored.id)))
        .find((row) => row.spec.id === id)
    return output?.spec.displayName ?? id.replaceAll('_', ' ').toLowerCase()
  }
  const iterationLabel = (entry: RegionIteration): string => entry.path
    .map((segment, index) => index === 0
      ? message('regionInspector.iteration', { index: segment.iteration + 1 })
      : message('regionInspector.nestedIteration', { index: segment.iteration + 1 }))
    .join(' / ')
  const observedCount = (): number => new Set(inventory()?.iterations.flatMap((entry) => {
    const root = entry.path[0]
    return root === undefined ? [] : [`${root.nodeId}\0${root.iteration}`]
  }) ?? []).size
  const iterationSummary = (current: NonNullable<ReturnType<typeof inventory>>): string => {
    const total = current.finishedIterations ?? current.expectedIterations
    return total === undefined || total === null
      ? message('regionInspector.observedUnknown', { observed: observedCount() })
      : message('regionInspector.observed', { observed: observedCount(), total })
  }
  const status = (): string => {
    const state = node()?.state
    return state === undefined || state === 'done' || state === 'cached' ? '' : message(`regionInspector.state.${state}`)
  }
  const refusal = (): string => {
    const current = node()
    if (current?.state === 'error') {
      return props.execution.errors.find((error) => error.data?.['runtimeId'] === current.runtimeId)?.message
        ?? message('regionInspector.valueUnavailable')
    }
    if (current?.state === 'cancelled') {
      const regionId = inventory()?.runtimeId
      const failed = Object.entries(regionId === undefined ? {} : props.execution.regions[regionId]?.iterationStates ?? {})
        .find(([, state]) => state === 'failed')
      return failed === undefined ? message('regionInspector.cancelledByFailure')
        : message('regionInspector.cancelledByIteration', { index: Number(failed[0]) + 1 })
    }
    const reason = resultView()?.reason
    return message((current?.state === 'done' || current?.state === 'cached') && (reason === 'not-retained' || reason === 'evicted')
      ? 'regionInspector.notKept' : 'regionInspector.valueUnavailable')
  }

  return (
    <section class="region-iteration-inspector" data-testid="region-iteration-inspector">
      <h3>{message('regionInspector.title')}</h3>
      <Show when={inventory()} keyed>
        {(current) => (
          <>
            <Show when={selectedNode()}>{(resolved) => <p class="region-iteration-summary">{props.document.graphs[resolved().graphId]?.name}</p>}</Show>
            <p class="region-iteration-summary">{iterationSummary(current)}</p>
            <Show when={current.iterations.length > 0} fallback={<ProductEmptyState title={message('regionInspector.empty')} />}>
              <label>
                <span>{message('regionInspector.iterationLabel')}</span>
                <ProductSelect aria-label={message('regionInspector.iterationLabel')} value={iteration()?.key} onChange={setIterationKey}
                  options={current.iterations.map((entry) => ({ value: entry.key, label: iterationLabel(entry) }))} />
              </label>
              <label>
                <span>{message('regionInspector.nodeLabel')}</span>
                <ProductSelect aria-label={message('regionInspector.nodeLabel')} value={node()?.runtimeId} onChange={setRuntimeId}
                  options={(iteration()?.nodes ?? []).map((entry) => ({ value: entry.runtimeId, label: nodeLabel(entry) }))} />
              </label>
              <Show when={(node()?.outputIds.length ?? 0) > 0} fallback={<ProductEmptyState title={message('regionInspector.noOutputs')} />}>
                <label>
                  <span>{message('regionInspector.outputLabel')}</span>
                  <ProductSelect aria-label={message('regionInspector.outputLabel')} value={selectedOutput()} onChange={setOutputId}
                    options={(node()?.outputIds ?? []).map((value) => ({ value, label: outputLabel(value) }))} />
                </label>
                <div class="region-iteration-identity">
                  <Show when={status()}>{(label) => <span class="region-iteration-provenance" data-provenance={node()?.state}>{label()}</span>}</Show>
                  <Show when={node()?.progress !== undefined}>
                    <div class="region-iteration-progress">
                      <span>{message('regionInspector.progress', { percent: Math.round(node()!.progress! * 100) })}</span>
                      <ProductProgress label={message('regionInspector.progress', { percent: Math.round(node()!.progress! * 100) })} value={node()!.progress} />
                    </div>
                  </Show>
                </div>
                <Show when={props.values !== undefined} fallback={<ProductEmptyState title={message('regionInspector.ownerUnavailable')} />}>
                  <Show when={!loading()} fallback={<ProductEmptyState tone="loading" title={message('regionInspector.loading')} />}>
                    <Show when={resultView()} keyed>
                      {(value) => <Show when={value.available} fallback={
                        <div data-state="refused" role="status">
                          <ProductEmptyState title={refusal()} />
                        </div>
                      }>
                        <dl class="region-iteration-value" data-state="available">
                          <dt>{message('regionInspector.type')}</dt><dd>{typeProblemWords(typeExprFromTypeId(value.typeId), 'name', props.typeDisplayNames)}</dd>
                          <Show when={value.value !== undefined}>
                            <dt>{message('regionInspector.value')}</dt><dd>{value.value}</dd>
                          </Show>
                        </dl>
                      </Show>}
                    </Show>
                  </Show>
                </Show>
              </Show>
            </Show>
          </>
        )}
      </Show>
    </section>
  )
}
