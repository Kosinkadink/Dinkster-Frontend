import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js'
import { asGraphDefId, asLineageId, asNodeId, createSignal as coreSignal, diag, t, type Diagnostic, type NodeData, type WidgetRegistry, type WorkflowDocument } from '@dinkster/core'
import {
  CanvasRenderer,
  canvasColorsForTheme,
  canvasPaintTokens,
  canvasTypePaintForTheme,
  createRegistryPainter,
  defaultTokens,
  problemBoxPlacement,
  problemBadge,
  PROBLEM_ERROR_BADGE,
  PROBLEM_WARNING_BADGE,
  type DesignTokens,
  type TextMeasurer,
  type WidgetMeasure,
  viewMeasure,
} from '@dinkster/canvas'
import {
  createWidgetRegistry,
  registerCoreWidgets,
  widgetRegistrationDoors,
} from '@dinkster/widgets'
import {
  problemBoxGallery,
  type ProblemBoxGalleryCard,
} from '../../canvas/gallery/problem-box.js'
import type { LucideIcon } from 'lucide-solid'
import Check from 'lucide-solid/icons/check'
import Download from 'lucide-solid/icons/download'
import FileSearch from 'lucide-solid/icons/file-search'
import FolderOpen from 'lucide-solid/icons/folder-open'
import Pencil from 'lucide-solid/icons/pencil'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import { ProblemBox, ProductPanel, ProductScrollbar } from '../src/index.js'
import { ProblemsGallery } from './problems.js'
import { deriveProblemProjection } from '../../app/src/problem-display.js'
import { problemBoxLines, problemBoxRows, runtimeProblemBoxLines } from '../../app/src/problem-box.js'
import { NodeProblemBox } from '../../app/src/NodeProblemBox.js'
import { ProblemsPanel } from '../../app/src/ProblemsPanel.js'
import type { AppState, Tab } from '../../app/src/app-state.js'
import { SettingsDialog } from '../../app/src/SettingsDialog.js'
import { CommandRegistry, KeybindingRegistry, SettingsRegistry } from '../../app/src/settings.js'
import { registerAutomaticFixSettings } from '../../app/src/automatic-fixes.js'

/** Room under the nodes for their tabs, and under the lowest box, in px. */
const TAB_ROOM = 24

/** The icons the app's problem box gives these actions. */
const actionIcon = (label: string): LucideIcon | undefined => label === 'Edit field' ? Pencil
  : label === 'Download models' ? Download
  : label === 'Locate or replace' ? FileSearch
  : label === 'Open model management' || label === 'Open Storage' ? FolderOpen
  : label === 'Check again' ? RotateCw
  : label.startsWith('Use ') ? Check : undefined

interface PlacedBox {
  readonly box: ProblemBoxGalleryCard['boxes'][number]
  readonly x: number
  readonly y: number
  readonly maxWidth: number
  readonly minWidth: number
  readonly editorLines?: ReturnType<typeof runtimeProblemBoxLines>
}

function problemPanelApp(graphId: string, nodes: readonly NodeData[]): AppState {
  const doc: WorkflowDocument = {
    format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('problem-gallery'), root: asGraphDefId(graphId),
    graphs: { [graphId]: { id: asGraphDefId(graphId), name: 'Gallery', nodes: Object.fromEntries(nodes.map((node) => [node.id, node])),
      links: {}, nets: {}, reroutes: {}, nextOrdinal: nodes.length + 1 } },
    view: { graphs: {} },
  }
  const tab = {
    id: 'gallery', store: { doc }, graphStack: coreSignal<readonly string[]>([graphId]), instancePath: coreSignal<readonly string[]>([]),
  } as unknown as Tab
  // Gallery navigation stays local; diagnostic grouping still reads an actual document.
  return {
    tabs: coreSignal<readonly Tab[]>([tab]), activeTabId: coreSignal(tab.id), activeTab: () => tab,
    registryForTab: () => undefined, diagnosticFocus: coreSignal(undefined),
    problemReveal: coreSignal(undefined),
    runProblems: coreSignal(undefined),
    solveDiagnosticsLoading: coreSignal(false),
    workflowChecks: { workflowDependenciesChanged: coreSignal(0), missingWorkflowModels: () => undefined },
    compilePreviews: { comparisonCompilesChanged: coreSignal(0) },
    modelDownloadTasks: coreSignal(new Map()),
    projectNeeds: { projectNeedsReview: coreSignal(undefined) },
  } as unknown as AppState
}

function ProblemBoxCard(props: {
  card: (tokens: DesignTokens) => ProblemBoxGalleryCard
  id: string
  theme: 'dark' | 'light'
  registry: WidgetRegistry
}) {
  let canvas!: HTMLCanvasElement
  let frame!: HTMLDivElement
  const [boxes, setBoxes] = createSignal<readonly PlacedBox[]>([])
  const [caption, setCaption] = createSignal('')
  const [diagnostics, setDiagnostics] = createSignal<readonly Diagnostic[]>()
  const [panelApp, setPanelApp] = createSignal(problemPanelApp('gallery', []))
  const [highlighted, setHighlighted] = createSignal<Record<string, string | undefined>>({})
  let renderer: CanvasRenderer | undefined
  createEffect(() => {
    const theme = props.theme
    let disposed = false
    void Promise.all([
      document.fonts.load(`${defaultTokens.fontSize}px ${defaultTokens.fontFamily}`),
      document.fonts.load(
        `${canvasPaintTokens.type.semiboldWeight} ${defaultTokens.titleFontSize}px ${defaultTokens.fontFamily}`,
      ),
    ]).then(() => {
      if (disposed) return
      const tokens: DesignTokens = {
        ...defaultTokens,
        ...canvasTypePaintForTheme(theme),
        colors: canvasColorsForTheme(theme),
      }
      const card = props.card(tokens)
      setPanelApp(problemPanelApp(card.scene.graphId, card.scene.nodes.map((node) => ({ ...node.node, title: node.layout.title }))))
      setDiagnostics(card.diagnostics)
      const projection = card.diagnostics === undefined ? undefined : deriveProblemProjection({
        diagnostics: card.diagnostics,
        graphId: card.scene.graphId,
        instancePath: [],
        portSideOf: (nodeId, port) => card.scene.nodes.find((node) => node.id === nodeId)?.layout.pins
          .find((pin) => pin.portId === port)?.direction === 'out' ? 'output' : 'input',
      })
      const cardBoxes: readonly (ProblemBoxGalleryCard['boxes'][number] & {
        readonly editorLines?: ReturnType<typeof runtimeProblemBoxLines>
      })[] = projection === undefined ? card.boxes : card.scene.nodes.flatMap((node) => {
        const problems = projection.nodes[node.id]
        if (problems === undefined) return []
        const lines = problemBoxLines(problems, problemBoxRows(node), (row) => row)
          .map((line) => ({ ...line, actions: [] }))
        return [{ nodeId: node.id, nodeTitle: node.layout.title, lines, editorLines: lines }]
      })
      const nodesBottom = Math.max(...card.scene.nodes.map((node) => node.y + node.layout.height))
      const scale = card.scale ?? 1
      const height = nodesBottom * scale + TAB_ROOM
      canvas.style.width = `${card.width}px`
      canvas.style.height = `${height}px`
      frame.style.width = `${card.width}px`
      frame.style.height = `${height}px`
      renderer?.dispose()
      renderer = new CanvasRenderer(canvas, tokens, createRegistryPainter(props.registry))
      renderer.setReducedMotion(true)
      renderer.setGridVisible(false)
      renderer.setScene(card.scene)
      renderer.setNodeStates(card.states ?? {})
      renderer.setBadges(projection === undefined ? card.badges : Object.fromEntries(Object.entries(projection.nodes).map(([node, lines]) => [
        node, (['error', 'warning'] as const).flatMap((kind) => {
          const count = lines.filter((line) => line.kind === kind).length
          return count === 0 ? [] : [problemBadge(kind === 'error' ? PROBLEM_ERROR_BADGE : PROBLEM_WARNING_BADGE, count)]
        }),
      ])))
      renderer.setRowMarks(projection?.rows ?? card.rowMarks)
      renderer.setProblemRowHighlight(card.highlight)
      renderer.setViewport({ x: 0, y: 0, scale })
      renderer.renderNow()
      const viewport = renderer.getViewport()
      setCaption(card.caption)
      setHighlighted(Object.fromEntries(card.boxes.map((box) => [box.nodeId, box.highlighted])))
      setBoxes(cardBoxes.flatMap((box) => {
        const node = card.scene.nodes.find((candidate) => candidate.id === box.nodeId)
        if (node === undefined) return []
        const at = problemBoxPlacement(node, renderer!.getNodeBadgeLayout(node), viewport, card.width)
        return at === undefined ? [] : [{ box, x: at.x, y: at.y, maxWidth: at.maxWidth, minWidth: at.minWidth,
          ...(box.editorLines !== undefined ? { editorLines: box.editorLines }
          : card.run === undefined ? {} : { editorLines: runtimeProblemBoxLines(card.run.diagnostics,
            card.run.diagnostics.map((diagnostic, seq) => ({ level: card.run!.level === 'warning' ? 'warning' : 'info', message: diagnostic.message, seq, timestamp: 0 })),
            card.run.level, problemBoxRows(node)) }),
        }]
      }))
      // The boxes wrap to their nodes' widths, so the frame grows to hold them once drawn.
      requestAnimationFrame(() => {
        if (disposed) return
        const below = Math.max(0, ...[...frame.querySelectorAll<HTMLElement>('.problem-box')]
          .map((element) => element.offsetTop + element.offsetHeight))
        frame.style.height = `${Math.max(height, below + TAB_ROOM)}px`
        canvas.dataset.ready = `${props.id}-${theme}`
      })
    })
    onCleanup(() => {
      disposed = true
      renderer?.dispose()
      renderer = undefined
      delete canvas.dataset.ready
    })
  })
  // Pointing at a line lights its row, as in the editor; a minimized node has no rows to light.
  const point = (nodeId: string, key: string | undefined, row: string | undefined): void => {
    setHighlighted((current) => ({ ...current, [nodeId]: key }))
    const node = renderer?.getScene().nodes.find((candidate) => candidate.id === nodeId)
    renderer?.setProblemRowHighlight(row === undefined || node?.layout.minimized === true ? undefined : { nodeId, row })
  }
  return (
    <><figure class="dinkster-canvas-example">
      <div ref={frame} class="dinkster-problem-box-frame">
        <canvas
          ref={canvas}
          role="img"
          aria-label={`${props.id} in ${props.theme} theme`}
          data-testid={`problem-box-${props.id}`}
        />
        <For each={boxes()}>
          {(placed) => (
            <Show when={placed.editorLines} fallback={<ProblemBox
              nodeId={placed.box.nodeId}
              label={`Problems of ${placed.box.nodeTitle}`}
              lines={placed.box.lines.map((line) => ({
                ...line,
                actions: line.actions.map((action) => ({ id: action.label, icon: actionIcon(action.label), ...action })),
              }))}
              {...(highlighted()[placed.box.nodeId] === undefined ? {} : { highlighted: highlighted()[placed.box.nodeId]! })}
              x={placed.x}
              y={placed.y}
              maxWidth={placed.maxWidth}
              minWidth={placed.minWidth}
              onPointLine={(line) => point(placed.box.nodeId, line?.key, line?.row)}
            />}>
              {(lines) => <NodeProblemBox
                nodeId={placed.box.nodeId} nodeTitle={placed.box.nodeTitle}
                lines={lines()} x={placed.x} y={placed.y} maxWidth={placed.maxWidth} minWidth={placed.minWidth}
                {...(highlighted()[placed.box.nodeId] === undefined ? {} : { highlighted: highlighted()[placed.box.nodeId]! })}
                onPointLine={(line) => point(placed.box.nodeId, line?.key, line?.row)}
                onAction={() => {}}
              />}
            </Show>
          )}
        </For>
      </div>
      <Show when={diagnostics()}>
        <ProductPanel>
          <ProblemsPanel app={panelApp()} diagnostics={() => diagnostics() ?? []} compatSkips={() => []} />
        </ProductPanel>
      </Show>
      <figcaption class="dinkster-metadata">{caption()}</figcaption>
    </figure><ProductScrollbar /></>
  )
}

/** The node's problem box: its states, painted by the production renderer and the product box. */
export function ProblemBoxGallery(props: { theme: 'dark' | 'light' }) {
  const registry = createWidgetRegistry()
  registerCoreWidgets(widgetRegistrationDoors(registry))
  const measureContext = document.createElement('canvas').getContext('2d')!
  const cardsFor = (tokens: DesignTokens) => {
    const measure: TextMeasurer = (text, role) => {
      const title = role === 'title' || role === 'renamedTitle'
      measureContext.font = `${title ? `${canvasPaintTokens.type.semiboldWeight} ` : ''}${title ? tokens.titleFontSize : tokens.fontSize}px ${tokens.fontFamily}`
      return measureContext.measureText(text).width
    }
    const widgetMeasure: WidgetMeasure = (spec) => {
      const kind = registry.kind(spec.widgetType)
      const view = registry.viewsFor(spec.widgetType).find((candidate) => candidate.id === kind?.defaultView(spec))
      return view ? viewMeasure(view, spec) : undefined
    }
    return problemBoxGallery(tokens, measure, widgetMeasure)
  }
  const ids = cardsFor(defaultTokens).map((card) => card.id)
  const settings = new SettingsRegistry({ getItem: () => null, setItem: () => {} })
  registerAutomaticFixSettings(settings)
  const commands = new CommandRegistry()
  const keybindings = new KeybindingRegistry(settings)
  return (
    <div class="dinkster-canvas-examples">
        <ProblemsGallery />
        <For each={ids}>
          {(id) => (
            <ProblemBoxCard
              id={id}
              theme={props.theme}
              registry={registry}
              card={(tokens) => cardsFor(tokens).find((card) => card.id === id)!}
            />
          )}
        </For>
        <For each={[true, false]}>{(offered) => {
          const app = problemPanelApp('root', [
            { id: asNodeId('item'), type: 'GalleryGetItem', title: 'Get item', values: {} },
            { id: asNodeId('other'), type: offered ? 'GallerySampler' : 'GalleryResize', title: offered ? 'Sampler' : 'Resize', values: {} },
          ])
          const item = diag('warning', 'environment', 'list.index.outside', 'Get item: item: Only 4 items are known.', {
            anchor: { occurrence: { instancePath: [], node: asNodeId('item') } },
          })
          const other = diag(offered ? 'warning' : 'error', 'environment', offered ? 'automatic.numberOutsideLimits' : 'rule.failed',
            offered ? 'Sampler: steps: Stored value 12000 is outside the allowed values.' : 'Resize: Width must be positive.', {
              anchor: { occurrence: { instancePath: [], node: asNodeId('other') } },
            })
          return (
            <><figure class="dinkster-canvas-example dinkster-problem-fixes-example" data-testid={offered ? 'fix-all-offered' : 'fix-all-unavailable'}>
              <ProductPanel>
                <ProblemsPanel app={app} diagnostics={() => [item, other]} compatSkips={() => []} fixes={{
                  forProblem: (problem) => ({ label: problem === item ? 'Use the last item' : offered ? 'Use 10000' : 'Edit field',
                    icon: problem === item || offered ? Check : Pencil,
                    labels: problem === item ? ['Use the last item', 'Storing...', 'Check again']
                      : offered ? ['Use 10000', 'Storing...', 'Check again'] : [], run: () => {} }),
                  all: () => offered ? { label: 'Fix all', labels: ['Fix all', 'Storing...'], run: () => {} } : undefined,
                }} />
              </ProductPanel>
              <figcaption class="dinkster-metadata">{offered
                ? 'Fix all is offered across the workflow because every open Ask me problem has an immediate fix. The fixed-order batch stores all or nothing in one undo step.'
                : 'Fix all is absent when a problem has no immediate fix. Downloads, installs, secrets, pickers and questions never run through Fix all.'}</figcaption>
            </figure><ProductScrollbar /></>
          )
        }}</For>
        <For each={['offered', 'storing', 'stale', 'no-output'] as const}>{(state) => {
          const app = problemPanelApp('root', [
            { id: asNodeId('portrait'), type: 'GallerySaveImage', title: 'Save image', values: {} },
            { id: asNodeId('movie'), type: 'GallerySaveVideo', title: 'Save video', values: {} },
          ])
          const noOutput = state === 'no-output'
          const item = diag('warning', 'environment', 'saveTarget.mountsMissing', state === 'stale'
            ? t('problemFix.workflowChanged') : noOutput
              ? `${t('saveTargetWidget.bothTitle', { id: 'renders' })} ${t('saveTargetWidget.noDefaultBody')}`
              : t('problemFix.saveTargetsMissing', { mounts: '"renders", "clips"' }), {
              refs: ['portrait', 'movie'].map((nodeId) => ({ graphId: 'root', nodeId, valueKey: 'target', portId: 'target', direction: 'input' as const })),
            })
          const label = t(state === 'storing' ? 'problemFix.storing' : state === 'stale' ? 'problemFix.checkAgain'
            : noOutput ? 'problems.action.modelStorage' : 'problemFix.useProjectDefaultForAll')
          return <><figure class="dinkster-canvas-example dinkster-problem-fixes-example" data-testid={`save-target-fix-${state}`}>
            <ProductPanel>
              <ProblemsPanel app={app} diagnostics={() => [item]} compatSkips={() => []} fixes={{
                forProblem: () => ({ label, icon: actionIcon(label), labels: [t('problemFix.useProjectDefaultForAll'), t('problemFix.storing'),
                  t('problemFix.checkAgain'), t('problems.action.modelStorage')], disabled: state === 'storing', run: () => {} }),
                all: () => state === 'offered' || state === 'storing' ? {
                  label: t(state === 'storing' ? 'problemFix.storing' : 'problemFix.fixAll'),
                  labels: [t('problemFix.fixAll'), t('problemFix.storing')], disabled: state === 'storing', run: () => {},
                } : undefined,
              }} />
            </ProductPanel>
            <figcaption class="dinkster-metadata">{state === 'offered'
              ? 'One fix covers all stored save targets whose mounts are missing. Names stay unchanged; Undo restores the targets together.'
              : state === 'storing' ? 'Storing disables the group action and Fix all while the same batch is in flight.'
              : state === 'stale' ? 'A changed workflow or mount snapshot needs Check again before anything is stored.'
              : 'Without a ready project output, the same missing-target entry opens Storage. Fix all is absent; a ready output restores the fix without reopening.'}</figcaption>
          </figure><ProductScrollbar /></>
        }}</For>
        <figure class="dinkster-canvas-example dinkster-automatic-fixes-example" data-testid="automatic-fixes-settings">
          <h3 class="dinkster-heading">Automatic fixes</h3>
          <SettingsDialog settings={settings} commands={commands} keybindings={keybindings}
            request={{ category: 'automaticFixes', id: 'automaticFixes.numberOutsideLimits' }} />
          <figcaption class="dinkster-metadata">Personal settings, outside the workflow. Every kind starts on Apply; only the two wire-removal kinds offer a second choice.</figcaption>
        </figure><ProductScrollbar />
    </div>
  )
}
