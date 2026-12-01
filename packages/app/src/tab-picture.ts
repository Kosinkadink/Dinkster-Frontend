import { buildScene, canvasColorsForTheme, canvasPaintTokens, canvasTypePaintForTheme, defaultTokens, drawMinimapGraph } from '@dinkster/canvas'
import { documentResolver } from '@dinkster/core'
import type { TooltipContent } from '@dinkster/ui'
import type { AppState } from './app-state.js'
import { canvasMeasures } from './canvas-measures.js'
import { projectExecutionNodeStates } from './execution-projection.js'
import { boardMinimapGraph, minimapSceneInput } from './minimap.js'

/** Resolve only when help opens, without mounting or activating an editor. */
export function tabPicture(app: AppState, tabId: string): TooltipContent['picture'] {
  const board = app.boards.entries.get().find((entry) => `page:board:${entry.id}` === tabId)
  const tab = app.tabs.get().find((tab) => tab.id === tabId && tab.editorKind === 'graph')
  if (!board && !tab) return undefined
  const registry = tab === undefined ? undefined : app.registryForTab(tab) ?? app.keptRegistryForTab(tab)
  // Until definitions arrive, a nonempty document's geometry is not known.
  const doc = tab?.store.doc
  if (doc && !registry && Object.keys(doc.graphs[doc.root]?.nodes ?? {}).length > 0) return undefined
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return undefined
  const width = canvasPaintTokens.minimap.fallbackWidth * 1.25
  const height = canvasPaintTokens.minimap.fallbackHeight * 1.25
  const dpr = window.devicePixelRatio || 1
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)
  ctx.scale(dpr, dpr)
  const theme = app.settings.get<string>('dinkster.theme') === 'light' ? 'light' : 'dark'
  const tokens = { ...defaultTokens, colors: canvasColorsForTheme(theme), ...canvasTypePaintForTheme(theme) }
  if (board) {
    drawMinimapGraph(ctx, {
      width, height, tokens,
      ...boardMinimapGraph(Object.values(board.session.doc.items)),
      nodeColors: app.settings.get<boolean>('canvas.minimap.nodes'),
      linkColors: app.settings.get<boolean>('canvas.minimap.nodes'),
    })
  } else if (tab && doc) {
    const scene = buildScene({
      document: doc,
      graphId: doc.root,
      resolve: documentResolver(doc, (type) => app.virtualNodeSchema(type) ?? registry?.resolve(type)),
      tokens,
      ...canvasMeasures(() => app.widgetRegistryForTab(tab)),
      seedControllerEnabled: app.settings.get<boolean>('features.seedController.enabled'),
      renderVirtualNode: (node) => app.virtualNodeKinds.get(node.type)?.render(node),
    })
    const execution = app.executionForTab(tab)
    const states = execution === undefined ? {} : projectExecutionNodeStates({
      states: execution.nodes, scene, instancePath: [], toSource: execution.artifact?.provenance.toSource,
    })
    drawMinimapGraph(ctx, {
      width, height, tokens,
      ...minimapSceneInput(scene, app.settings, states),
    })
  }
  return { src: canvas.toDataURL(), width, height }
}
