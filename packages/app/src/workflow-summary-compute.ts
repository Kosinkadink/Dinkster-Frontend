import {
  documentResolver,
  schemaForEditorRole,
  type NodeSchema,
  type SchemaResolver,
  type TypeAcceptance,
  type WorkflowDocument,
  widgetLooksOf,
} from '@dinkster/core'
import {
  buildScene,
  canvasPaintTokens,
  defaultTokens,
  drawMinimapGraph,
  type TextMeasurer,
  type WidgetMeasure,
  viewMeasure,
} from '@dinkster/canvas'
import type { ModelDownloadRequirement } from '@dinkster/client'
import {
  createWidgetRegistry,
  registerCoreWidgets,
  widgetRegistrationDoors,
} from '@dinkster/widgets'
import { workflowModelOccurrences } from './workflow-asset-locations.js'

type MinimapDrawOptions = Parameters<typeof drawMinimapGraph>[1]
export type LookupAnswers = Parameters<typeof workflowModelOccurrences>[2]

export interface WorkflowMinimapSummary {
  readonly nodes: NonNullable<MinimapDrawOptions['nodes']>
  readonly groups: NonNullable<MinimapDrawOptions['groups']>
  readonly links: NonNullable<MinimapDrawOptions['links']>
  readonly reroutes: NonNullable<MinimapDrawOptions['reroutes']>
}

export interface SerializedResolverPayload {
  readonly schemas: ReadonlyMap<string, NodeSchema>
  readonly typeDisplayNames?: ReadonlyMap<string, string> | undefined
  readonly typeAcceptance?: TypeAcceptance | undefined
}

export type WorkflowSummaryRequest =
  | {
      readonly id: number
      readonly kind: 'minimap'
      readonly cacheKey?: string | undefined
      readonly document: WorkflowDocument
      readonly resolver: SerializedResolverPayload
    }
  | {
      readonly id: number
      readonly kind: 'models'
      readonly cacheKey?: string | undefined
      readonly document: WorkflowDocument
      readonly resolver: SerializedResolverPayload
      readonly lookupAnswers: LookupAnswers
    }

export type WorkflowSummaryResponse =
  | {
      readonly id: number
      readonly ok: true
      readonly result: WorkflowMinimapSummary | readonly ModelDownloadRequirement[]
    }
  | {
      readonly id: number
      readonly ok: false
      readonly error: string
    }

let cachedWidgets: ReturnType<typeof createWidgetRegistry> | undefined
function summaryWidgets() {
  if (!cachedWidgets) {
    cachedWidgets = createWidgetRegistry()
    registerCoreWidgets(widgetRegistrationDoors(cachedWidgets))
  }
  return cachedWidgets
}

let cachedMeasureContext: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null | undefined
function summaryTextMeasurer(): TextMeasurer {
  if (cachedMeasureContext === undefined) {
    if (typeof OffscreenCanvas === 'function') {
      cachedMeasureContext = new OffscreenCanvas(1, 1).getContext('2d')
    } else if (typeof document !== 'undefined') {
      cachedMeasureContext = document.createElement('canvas').getContext('2d')
    } else {
      cachedMeasureContext = null
    }
  }
  return (value, role) => {
    const title = role === 'title' || role === 'renamedTitle'
    const size = title ? defaultTokens.titleFontSize : defaultTokens.fontSize
    if (cachedMeasureContext) {
      cachedMeasureContext.font = title
        ? `${canvasPaintTokens.type.semiboldWeight} ${defaultTokens.titleFontSize}px ${defaultTokens.fontFamily}`
        : `${defaultTokens.fontSize}px ${defaultTokens.fontFamily}`
      return cachedMeasureContext.measureText(value).width
    }
    return value.length * size * 0.56
  }
}

export function extractSchemasForDocument(
  document: WorkflowDocument,
  resolve: SchemaResolver,
): SerializedResolverPayload {
  const schemas = new Map<string, NodeSchema>()
  for (const graph of Object.values(document.graphs)) {
    for (const node of Object.values(graph.nodes)) {
      if (!schemas.has(node.type)) {
        const schema = resolve(node.type)
        if (schema !== undefined) schemas.set(node.type, schema)
      }
    }
  }
  const acceptance = resolve.typeAcceptance?.()
  return {
    schemas,
    ...(resolve.typeDisplayNames !== undefined ? { typeDisplayNames: resolve.typeDisplayNames } : {}),
    ...(acceptance !== undefined ? { typeAcceptance: acceptance } : {}),
  }
}

function hydrateResolver(payload: SerializedResolverPayload): SchemaResolver {
  return Object.assign((type: string) => payload.schemas.get(type), {
    forEditorRole: (role: string) => schemaForEditorRole(payload.schemas.values(), role),
    ...(payload.typeDisplayNames !== undefined ? { typeDisplayNames: payload.typeDisplayNames } : {}),
    ...(payload.typeAcceptance !== undefined ? { typeAcceptance: () => payload.typeAcceptance } : {}),
  })
}

export function computeWorkflowMinimapSummary(
  document: WorkflowDocument,
  resolverPayload: SerializedResolverPayload,
): WorkflowMinimapSummary {
  const widgets = summaryWidgets()
  const measure = summaryTextMeasurer()
  const widgetMeasure: WidgetMeasure = (spec) => {
    const kind = widgets.kind(spec.widgetType)
    if (!kind) return undefined
    const viewId = kind.defaultView(spec)
    const view = widgets.viewsFor(spec.widgetType).find((candidate) => candidate.id === viewId)
    return view ? viewMeasure(view, spec) : undefined
  }
  widgetMeasure.representations = widgetLooksOf(widgets)
  widgetMeasure.unavailable = (spec) => widgets.kind(spec.widgetType) === undefined
  const resolver = hydrateResolver(resolverPayload)
  const scene = buildScene({
    document,
    graphId: document.root,
    resolve: documentResolver(document, resolver),
    tokens: defaultTokens,
    measure,
    widgetMeasure,
  })
  return {
    nodes: scene.nodes.map((node) => ({
      x: node.x,
      y: node.y,
      width: node.layout.width,
      height: node.layout.height,
      bypassed: node.node.mode === 'bypassed',
      ...(node.color !== undefined ? { color: node.color } : {}),
    })),
    groups: scene.groups.map((group) => ({
      x: group.x,
      y: group.y,
      width: group.width,
      height: group.height,
      ...(group.color !== undefined ? { color: group.color } : {}),
    })),
    links: scene.links
      .filter((link) => link.hidden !== true)
      .map((link) => ({
        from: { x: link.x1, y: link.y1 },
        to: { x: link.x2, y: link.y2 },
        ...(link.typeName !== undefined ? { typeName: link.typeName } : {}),
      })),
    reroutes: scene.reroutes.map((point) => ({ x: point.x, y: point.y })),
  }
}

export function computeWorkflowModelRequirements(
  document: WorkflowDocument,
  resolverPayload: SerializedResolverPayload,
  lookupAnswers: LookupAnswers,
): readonly ModelDownloadRequirement[] {
  const resolver = hydrateResolver(resolverPayload)
  return [
    ...new Map(
      workflowModelOccurrences(document, resolver, lookupAnswers)
        .filter((model) => model.valid)
        .map(({ name, kind, asset }) => [
          JSON.stringify([name, kind, asset?.digest]),
          { name, kind, ...(asset === undefined ? {} : { asset }) },
        ]),
    ).values(),
  ]
}
