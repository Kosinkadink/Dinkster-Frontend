import { buildSceneKept, defaultTokens, type BuildSceneInput, type OutputTextMap, type Scene, type SceneKeep, type WidgetMeasure } from '@dinkster/canvas'
import {
  asNodeId, documentResolver, occurrenceDynamicView, occurrenceTypeSolver, setLocale, type OccurrenceSolveKeep, subgraphDefIdOf,
  type NodeSchema, type SchemaResolver, type WorkflowDocument,
} from '@dinkster/core'
import type { ViewRead } from './workflow-view-worker.js'
import { videoInputFacts } from './video-frames.js'
import { deriveSceneOverlays } from './scene-overlays.js'

export interface WorkflowScenesInput {
  readonly document: WorkflowDocument
  readonly schemas: ReadonlyMap<string, NodeSchema>
  readonly typeDisplayNames: SchemaResolver['typeDisplayNames']
  readonly typeAcceptance: ReturnType<NonNullable<SchemaResolver['typeAcceptance']>>
  readonly locale: string
  readonly seedControllerEnabled: boolean
  readonly schemasPending: boolean
  readonly catalogPending?: boolean
  /** The graph on screen. Without `presentation` the page already has its picture, so only the other graphs are worked out. */
  readonly current: { readonly path: readonly string[]; readonly graphId: string; readonly presentation?: Pick<BuildSceneInput,
    'buttonNoticeHeights' | 'fieldStatus' | 'missingNodeTitles' | 'editorControls' | 'occurrence'> }
  readonly onlyCurrent?: boolean
  readonly importMirrorPreviews?: boolean
  readonly live: boolean
  readonly recordedInputFacts?: boolean
  readonly widgetMeasureKey?: string
  readonly listCountChoices?: BuildSceneInput['listCountChoices']
  readonly listCountFallback?: BuildSceneInput['listCountFallback']
}
export type WorkflowScenes = readonly { readonly scene: Scene; readonly path: readonly string[]; readonly outputTexts?: OutputTextMap }[]

/** What the last complete pictures remembered, by root graph, and where this call puts what it remembers. */
export interface WorkflowSceneKeeps {
  readonly prior: ReadonlyMap<string, WorkflowGraphKeep>
  readonly next: Map<string, WorkflowGraphKeep>
}

/** What is kept for one graph: its picture, and its solve by each of the two solvers the pictures share. */
export interface WorkflowGraphKeep {
  readonly scene?: SceneKeep
  readonly types?: OccurrenceSolveKeep
  readonly projection?: OccurrenceSolveKeep
}

/**
 * Scene construction runs with captured host measurement and fact answers.
 * With `keeps`, a root picture keeps the nodes the change since `keeps.prior`
 * cannot have affected. The caller passes them only while text and widget
 * sizes cannot have changed, and adopts `keeps.next` only from a call in
 * which every question to the host was answered.
 */
export function workflowScenes(input: WorkflowScenesInput, read?: (query: ViewRead) => unknown,
  factCache = new Map<string, ReturnType<typeof videoInputFacts>>(), keeps?: WorkflowSceneKeeps): WorkflowScenes {
  setLocale(input.locale)
  // The pictures hold functions made here. Those must not reach the last pictures, or each picture would hold the one before it.
  let keeping = keeps
  const ask = (method: string, args: readonly unknown[]): unknown => read?.({ key: JSON.stringify([method, args]), method, args })
  const base = Object.assign((type: string) => input.schemas.get(type), {
    typeDisplayNames: input.typeDisplayNames, typeAcceptance: () => input.typeAcceptance,
  })
  const resolve = documentResolver(input.document, base)
  const fileFacts: NonNullable<BuildSceneInput['fileFacts']> = (digest) => ask('file', [digest]) as ReturnType<NonNullable<BuildSceneInput['fileFacts']>>
  const inputFacts = new Map<string, ReturnType<NonNullable<BuildSceneInput['inputFacts']>>>()
  const widgetMeasure: WidgetMeasure = (spec) => ask('widgetMeasure', [spec]) as ReturnType<WidgetMeasure>
  widgetMeasure.representations = (spec) => ask('representations', [spec]) as ReturnType<NonNullable<WidgetMeasure['representations']>>
  widgetMeasure.unavailable = (spec) => ask('unavailable', [spec]) as boolean
  const listCountEstimateOf: NonNullable<BuildSceneInput['listCountEstimateOf']> = (path, node, port) =>
    ask('listCount', [path, node, port]) as ReturnType<NonNullable<BuildSceneInput['listCountEstimateOf']>>
  // One pair of solvers for every graph drawn here: each picture needs the types of the graphs around it.
  const keptBy = (solver: 'types' | 'projection') => keeping === undefined ? {} : { kept: {
    prior: (graphId: string) => keeping?.prior.get(graphId)?.[solver],
    out: (graphId: string, keep: OccurrenceSolveKeep) => { keeping?.next.set(graphId, { ...keeping.next.get(graphId), [solver]: keep }) },
  } }
  const solvers = { types: occurrenceTypeSolver(input.document, resolve, keptBy('types')),
    projection: occurrenceTypeSolver(input.document, resolve, { estimateOf: listCountEstimateOf, ...(input.live ? { fileFacts } : {}), ...keptBy('projection') }) }
  const result: { scene: Scene; path: readonly string[]; outputTexts?: OutputTextMap }[] = []
  const currentGraph = input.current.graphId
  const visit = (graphId: string, path: readonly string[], ancestors: ReadonlySet<string>): void => {
    if (ancestors.has(graphId)) return
    const isCurrent = graphId === currentGraph && JSON.stringify(path) === JSON.stringify(input.current.path)
    if (!isCurrent || input.current.presentation !== undefined) build(graphId, path, isCurrent)
    if (input.onlyCurrent) return
    for (const node of Object.values(input.document.graphs[graphId]?.nodes ?? {})) {
      const child = subgraphDefIdOf(node.type)
      if (child !== undefined) visit(child, [...path, node.id], new Set([...ancestors, graphId]))
    }
  }
  const build = (graphId: string, path: readonly string[], isCurrent: boolean): void => {
    const kept = buildSceneKept({
      document: input.document, graphId, resolve, schemasPending: input.schemasPending,
      ...(keeping === undefined ? {} : { keepToken: JSON.stringify([input.locale, input.live, input.recordedInputFacts === true]) }),
      ...(input.listCountChoices === undefined ? {} : { listCountChoices: input.listCountChoices }),
      ...(input.listCountFallback === undefined ? {} : { listCountFallback: input.listCountFallback }),
      listCountEstimateOf, solvers,
      tokens: { ...defaultTokens, typeDisplayNames: input.typeDisplayNames },
      seedControllerEnabled: input.seedControllerEnabled,
      ...(path.length === 0 ? {} : { occurrence: {
        owner: { instancePath: path.slice(0, -1).map(asNodeId), node: asNodeId(path.at(-1)!) },
        plannerAvailable: false,
      } }),
      ...(isCurrent ? input.current.presentation : {}),
      measure: (text, role) => ask('measure', [text, role]) as number ?? 0,
      widgetMeasure,
      renderVirtualNode: (node) => ask('virtual', [node]) as ReturnType<NonNullable<BuildSceneInput['renderVirtualNode']>>,
      ...(input.live ? {
        lookupAnswers: (lookup, args) => ask('lookup', [lookup, args]) as ReturnType<NonNullable<BuildSceneInput['lookupAnswers']>>,
        fileFacts,
        inputFacts: (graphId, nodeId, field) => {
          const key = JSON.stringify([graphId, nodeId, field])
          if (!inputFacts.has(key)) {
            const graph = input.document.graphs[graphId]
            if (!factCache.has(key)) factCache.set(key, graph && videoInputFacts(graph, base, fileFacts, nodeId, field))
            const chosen = factCache.get(key)
            inputFacts.set(key, !input.recordedInputFacts || chosen && !chosen.pending?.length ? chosen
              : ask('input', [graphId, nodeId, field, chosen]) as ReturnType<NonNullable<BuildSceneInput['inputFacts']>>)
          }
          return inputFacts.get(key)
        },
      } satisfies Partial<BuildSceneInput> : {}),
      storedValueProblem: (row, value) => ask('problem', [graphId, path, row, value]) as boolean,
      occurrenceView: occurrenceDynamicView(input.document, resolve, path, path.length === 0 ? graphId : input.document.root),
    }, path.length === 0 ? keeping?.prior.get(graphId)?.scene : undefined)
    if (kept.keep !== undefined) keeping?.next.set(graphId, { ...keeping.next.get(graphId), scene: kept.keep })
    const scene = kept.scene
    const outputTexts = input.importMirrorPreviews === undefined ? undefined : deriveSceneOverlays({
      scene, exec: undefined, graphId, doc: input.document, def: input.document.graphs[graphId],
      instancePath: path, frozen: false, exactProducer: undefined, resolveSchema: resolve,
      mirrorPreviews: input.importMirrorPreviews, previewRendererFor: () => undefined,
      loader: { sourceFor: () => undefined, peekSource: () => undefined, resolve: () => undefined },
      values: undefined,
    }).outputTexts
    result.push({ scene, path, ...(outputTexts === undefined ? {} : { outputTexts }) })
  }
  visit(input.onlyCurrent ? currentGraph : input.document.root, input.onlyCurrent ? input.current.path : [], new Set())
  keeping = undefined
  return result
}
