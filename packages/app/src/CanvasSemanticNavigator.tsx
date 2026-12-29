import { For, Show, createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js'
import { formatReadOnlyWidgetValue, t, typeExprFromTypeId, typeProblemWords, type NodeProgress, type TypeDisplayNames, type TypeExpr } from '@dinkster/core'
import { ProductShortcutText, ProductScrollbar } from '@dinkster/ui'
import {
  boundarySceneId,
  memberSpans,
  nodesInGroup,
  typeExprCanonicalLabel,
  type DataPanelMap,
  type NodeBadge,
  type NodeOutputText,
  type OutputTextMap,
  type PinLayout,
  outputRowKey,
  type RowProblemMap,
  type Scene,
  type SceneLinkEnd,
  type SceneNode,
} from '@dinkster/canvas'
import { useAppMessage } from './locale.js'
import { wireDescription } from './wire-description.js'

export const CANVAS_SEMANTIC_WINDOW_SIZE = 5

export type CanvasSemanticTarget =
  | { readonly kind: 'node'; readonly id: string }
  /** The title bar's minimize arrow of one node. */
  | { readonly kind: 'minimize'; readonly nodeId: string }
  | { readonly kind: 'groupAction'; readonly nodeId: string; readonly construct: string; readonly action: 'add' | 'remove' | 'up' | 'down'; readonly member?: string }
  | { readonly kind: 'port'; readonly nodeId: string; readonly id: string; readonly direction: 'in' | 'out'; readonly widgetTap?: true }
  | { readonly kind: 'widget'; readonly nodeId: string; readonly valueKey: string }
  | { readonly kind: 'boundary'; readonly id: string }
  | { readonly kind: 'link'; readonly id: string }
  | { readonly kind: 'reroute'; readonly id: string }
  | { readonly kind: 'net'; readonly id: string }
  | { readonly kind: 'group'; readonly id: string }

export interface CanvasSemanticItem {
  readonly key: string
  readonly category: CanvasSemanticTarget['kind']
  readonly label: string
  readonly kindLabel: string
  readonly name: string
  readonly detail?: string
  readonly target: CanvasSemanticTarget
}

export interface CanvasSemanticSource {
  readonly typeDisplayNames?: TypeDisplayNames | undefined
  readonly scene: Scene
  readonly states: Readonly<Record<string, NodeProgress>>
  readonly badges: Readonly<Record<string, readonly NodeBadge[]>>
  readonly rowProblems: RowProblemMap
  readonly outputTexts: OutputTextMap
  readonly dataPanels?: DataPanelMap | undefined
}

const pinConnectionKey = (
  nodeId: string,
  direction: 'in' | 'out',
  port: string,
  kind: 'port' | 'widgetTap' | 'boundary' = 'port',
): string => JSON.stringify([kind, nodeId, direction, port])

const pinConnectionKeyOf = (nodeId: string, pin: PinLayout, boundary = false): string =>
  pinConnectionKey(
    nodeId,
    pin.direction,
    pin.address.port,
    boundary ? 'boundary' : pin.widgetTap === true ? 'widgetTap' : 'port',
  )

const pinName = (node: Pick<SceneNode, 'layout'>, pin: PinLayout): string => {
  for (const row of node.layout.rows) {
    if (row.kind === 'ports') {
      const slot = pin.direction === 'in' ? row.input : row.output
      if (slot?.portId === pin.portId) return slot.name ?? slot.label
    } else if (row.kind === 'widget' && row.inputId === pin.address.port) {
      if (pin.direction === 'in' || pin.widgetTap === true) return row.name ?? row.label
    }
  }
  return pin.label ?? pin.address.port
}

const badgeStatus = (badge: NodeBadge): string | undefined => {
  switch (badge.id) {
    case 'core.error': return 'runtime error'
    case 'core.error.lastRun': return 'runtime error from the last run, changed since'
    case 'core.execution.blocked': return badge.glyph
    case 'core.execution.expanded': return badge.glyph
    case 'core.price': return badge.price?.exact ?? badge.glyph
    case 'core.problem.error': return badge.glyph.toLowerCase()
    case 'core.problem.warning': return badge.glyph.toLowerCase()
    case 'core.mode.muted': return 'muted'
    case 'core.mode.bypassed': return 'bypassed'
    case 'core.conversionReview': return 'review'
    case 'core.deprecated': return 'deprecated'
    default: return undefined
  }
}

const nodeStatus = (
  node: SceneNode,
  state: NodeProgress | undefined,
  badges: readonly NodeBadge[],
): string => {
  const status = new Set<string>()
  if (node.unrecognized === true || node.missingSchema === true) status.add('unrecognized')
  if (node.node.mode === 'muted') status.add('muted')
  if (node.node.mode === 'bypassed') status.add('bypassed')
  if (state !== undefined) {
    if (state.state === 'running' && state.value !== undefined) {
      const ratio = state.max !== undefined && state.max > 0 ? state.value / state.max : state.value
      status.add(`running ${Math.round(Math.max(0, Math.min(1, ratio)) * 100)} percent`)
    } else status.add(state.state)
  }
  for (const badge of badges) {
    const label = badgeStatus(badge)
    if (label !== undefined) status.add(label)
  }
  return [...status].join(', ')
}

const nodeOutputStatus = (output: NodeOutputText | undefined): string | undefined => {
  if (output === undefined) return undefined
  if (output.unknown === true) return 'no value yet'
  const text = output.text.split('\n').map((line) => line.trim()).filter(Boolean)
  if (output.error === true) {
    if (text[0]?.toLowerCase() === 'preview error') text.shift()
    return `preview error: ${text.join(', ')}`
  }
  return `${output.stale === true ? 'stale ' : ''}recorded result: ${text.join(', ')}`
}

const endpointName = (
  end: SceneLinkEnd,
  direction: 'in' | 'out',
  nodes: ReadonlyMap<string, SceneNode>,
  reroutes: ReadonlyMap<string, string>,
  pinNames: ReadonlyMap<string, string>,
): string => {
  if (end.kind === 'port') {
    const node = nodes.get(end.node)
    const port = pinNames.get(pinConnectionKey(end.node, direction, end.port)) ?? end.port
    return `${node?.layout.title ?? end.node}.${port}`
  }
  if (end.kind === 'widgetTap') {
    const input = pinNames.get(pinConnectionKey(end.node, 'out', end.input, 'widgetTap')) ?? end.input
    return `${nodes.get(end.node)?.layout.title ?? end.node}.${input}`
  }
  if (end.kind === 'reroute') return reroutes.get(end.reroute) ?? `reroute ${end.reroute}`
  const id = boundarySceneId(end.side)
  const port = pinNames.get(pinConnectionKey(id, direction, end.item, 'boundary')) ?? end.item
  return `${end.side} boundary.${port}`
}

const endpointConnectionKey = (end: SceneLinkEnd, direction: 'in' | 'out'): string | undefined => {
  if (end.kind === 'port') return pinConnectionKey(end.node, direction, end.port)
  if (end.kind === 'widgetTap') return pinConnectionKey(end.node, 'out', end.input, 'widgetTap')
  if (end.kind === 'boundary') return pinConnectionKey(boundarySceneId(end.side), direction, end.item, 'boundary')
  return undefined
}

const WIDGET_VALUE_TEXT_LIMIT = 80

/** A row's value on one line, cut short when long. */
const widgetValueText = (value: unknown, spec: Parameters<typeof formatReadOnlyWidgetValue>[1]): string => {
  if (value === undefined || value === null) return 'no value'
  const text = formatReadOnlyWidgetValue(value, spec).replace(/\s+/g, ' ').trim()
  if (text === '') return 'empty'
  return text.length > WIDGET_VALUE_TEXT_LIMIT ? `${text.slice(0, WIDGET_VALUE_TEXT_LIMIT)}...` : text
}

export function buildCanvasSemanticItems(source: CanvasSemanticSource): readonly CanvasSemanticItem[] {
  const { scene } = source
  const typeDescription = (type: TypeExpr): string => {
    const label = typeProblemWords(type, 'name', source.typeDisplayNames)
    return label !== typeProblemWords(type, 'name') ? `${label} (${typeExprCanonicalLabel(type)})` : label
  }
  const items: CanvasSemanticItem[] = []
  const nodes = new Map(scene.nodes.map((node) => [node.id, node]))
  const reroutes = new Map(scene.reroutes.map((reroute) => [reroute.id, `reroute ${reroute.id}`]))
  const pinNames = new Map<string, string>()
  const connections = new Map<string, number>()
  const groupsForNode = new Map<string, string[]>()

  for (const node of scene.nodes) {
    for (const pin of node.layout.pins) {
      pinNames.set(pinConnectionKeyOf(node.id, pin), pinName(node, pin))
    }
  }
  for (const boundary of scene.boundaryNodes) {
    const id = boundarySceneId(boundary.side)
    for (const pin of boundary.layout.pins) {
      pinNames.set(pinConnectionKeyOf(id, pin, true), pinName(boundary, pin))
    }
  }
  const countConnection = (key: string): void => {
    connections.set(key, (connections.get(key) ?? 0) + 1)
  }
  for (const link of scene.links) {
    const from = endpointConnectionKey(link.from, 'out')
    const to = endpointConnectionKey(link.to, 'in')
    if (from !== undefined) countConnection(from)
    if (to !== undefined) countConnection(to)
  }
  for (const stub of scene.netStubs) {
    countConnection(pinConnectionKey(
      stub.nodeId,
      stub.role === 'source' ? 'out' : 'in',
      stub.portId,
    ))
  }
  for (const group of scene.groups) {
    for (const nodeId of nodesInGroup(scene, group)) {
      const memberships = groupsForNode.get(nodeId) ?? []
      memberships.push(group.title)
      groupsForNode.set(nodeId, memberships)
    }
  }

  for (const node of scene.nodes) {
    const visiblePins = node.layout.pins.filter((pin) => !pin.lineHidden)
    const inputs = visiblePins.filter((pin) => pin.direction === 'in').length
    const outputs = visiblePins.length - inputs
    const status = nodeStatus(node, source.states[node.id], source.badges[node.id] ?? [])
    const outputStatus = nodeOutputStatus(source.outputTexts[node.id])
    const memberships = groupsForNode.get(node.id)
    const hiddenConnectedInputs = node.layout.minimized
      ? node.layout.pins.filter((pin) =>
          pin.direction === 'in' && (connections.get(pinConnectionKeyOf(node.id, pin)) ?? 0) > 0).length
      : 0
    const hiddenConnectedOutputs = node.layout.minimized
      ? node.layout.pins.filter((pin) =>
          pin.direction === 'out' && (connections.get(pinConnectionKeyOf(node.id, pin)) ?? 0) > 0).length
      : 0
    const details = [
      `${inputs} input${inputs === 1 ? '' : 's'}`,
      `${outputs} output${outputs === 1 ? '' : 's'}`,
      ...(node.layout.minimized
        ? [
            'minimized',
            `${hiddenConnectedInputs} hidden connected input${hiddenConnectedInputs === 1 ? '' : 's'}`,
            `${hiddenConnectedOutputs} hidden connected output${hiddenConnectedOutputs === 1 ? '' : 's'}`,
          ]
        : []),
      ...(memberships === undefined ? [] : [`in ${memberships.join(', ')}`]),
      ...(status === '' ? [] : [status]),
      ...(outputStatus === undefined ? [] : [outputStatus]),
      ...(source.dataPanels?.[node.id] ?? []).map((row) =>
        `${row.label === '' ? '' : `${row.label}: `}${row.text}${row.accessibleDescription === undefined ? '' : ` (${row.accessibleDescription})`}`),
    ]
    items.push({
      key: `node:${node.id}`,
      category: 'node',
      label: `Node: ${node.layout.title}, ${details.join(', ')}`,
      kindLabel: 'Node',
      name: node.layout.title,
      detail: details.join(', '),
      target: { kind: 'node', id: node.id },
    })
    items.push({
      key: `minimize:${node.id}`,
      category: 'minimize',
      label: `Button: ${node.layout.minimized ? 'Restore' : 'Minimize'} ${node.layout.title}`,
      kindLabel: 'Button',
      name: node.layout.minimized ? 'Restore' : 'Minimize',
      detail: node.layout.title,
      target: { kind: 'minimize', nodeId: node.id },
    })
    if (node.layout.minimized) continue
    for (const pin of node.layout.pins) {
      if (pin.lineHidden) continue
      const name = pinName(node, pin)
      const count = connections.get(pinConnectionKeyOf(node.id, pin)) ?? 0
      const problem = source.rowProblems[node.id]?.[pin.direction === 'in' ? pin.portId : outputRowKey(pin.portId)]
      const traits = [
        typeDescription(pin.type),
        ...(pin.matchVariable !== undefined ? [`match ${pin.matchVariable}`] : []),
        ...(pin.inferred === true ? ['inferred'] : []),
        ...(pin.optional === true ? ['optional'] : []),
        ...(pin.maybeAbsent === true ? ['may be absent'] : []),
        ...(problem === undefined ? [] : [problem]),
        count === 0 ? 'not connected' : `${count} connection${count === 1 ? '' : 's'}`,
      ]
      items.push({
        key: `port:${node.id}:${pin.direction}:${pin.portId}${pin.widgetTap === true ? ':tap' : ''}`,
        category: 'port',
        label: `${pin.direction === 'in' ? 'Input' : 'Output'}: ${name} of ${node.layout.title}, ${traits.join(', ')}`,
        kindLabel: pin.direction === 'in' ? 'Input' : 'Output',
        name,
        detail: `${node.layout.title}, ${traits.join(', ')}`,
        target: {
          kind: 'port', nodeId: node.id, id: pin.portId, direction: pin.direction,
          ...(pin.widgetTap === true ? { widgetTap: true as const } : {}),
        },
      })
    }
    const groupActions = new Set<string>()
    const memberIndices = new Map<string, ReadonlyMap<string, number>>()
    for (const row of node.layout.rows) {
      const actions: { action: 'add' | 'remove' | 'up' | 'down'; construct: string; member?: string; label: string }[] = []
      if (row.kind === 'growth') actions.push({ action: 'add', construct: row.construct, label: row.label })
      if ('remove' in row && row.remove !== undefined) actions.push({ action: 'remove', ...row.remove, label: t('canvas.menu.remove') })
      if ('reorder' in row && row.reorder !== undefined) {
        const grip = row.reorder
        let indices = memberIndices.get(grip.construct)
        if (indices === undefined) {
          indices = new Map(memberSpans(node.layout, grip.construct).map((span, index) => [span.member, index]))
          memberIndices.set(grip.construct, indices)
        }
        const index = indices.get(grip.member) ?? -1
        if (index > 0) actions.push({ action: 'up', ...grip, label: t('canvas.menu.moveUp') })
        if (index >= 0 && index < indices.size - 1) actions.push({ action: 'down', ...grip, label: t('canvas.menu.moveDown') })
      }
      for (const action of actions) {
        const key = `groupAction:${node.id}:${action.construct}:${action.member ?? ''}:${action.action}`
        if (groupActions.has(key)) continue
        groupActions.add(key)
        const detail = [node.layout.title, action.construct, action.member].filter(Boolean).join(', ')
        items.push({
          key,
          category: 'groupAction', label: `${action.label}, ${detail}`, kindLabel: '', name: action.label, detail,
          target: { kind: 'groupAction', nodeId: node.id, construct: action.construct, action: action.action,
            ...(action.member === undefined ? {} : { member: action.member }) },
        })
      }
      if (row.kind !== 'widget') continue
      const connected = (connections.get(pinConnectionKey(node.id, 'in', row.address.port)) ?? 0) > 0
      items.push({
        key: `widget:${node.id}:${row.valueKey}`,
        category: 'widget',
        label: `Row: ${row.name ?? row.label} of ${node.layout.title}, ${widgetValueText(node.node.values[row.valueKey], row.spec)}${connected ? ', connected' : ''}`,
        kindLabel: 'Row',
        name: row.name ?? row.label,
        detail: `${node.layout.title}, ${widgetValueText(node.node.values[row.valueKey], row.spec)}${connected ? ', connected' : ''}`,
        target: { kind: 'widget', nodeId: node.id, valueKey: row.valueKey },
      })
    }
  }

  for (const boundary of scene.boundaryNodes) {
    const id = boundarySceneId(boundary.side)
    const portCount = boundary.layout.pins.length
    items.push({
      key: `boundary:${boundary.side}`,
      category: 'boundary',
      label: `${boundary.side === 'inputs' ? 'Inputs' : 'Outputs'} boundary, ${portCount} port${portCount === 1 ? '' : 's'}`,
      kindLabel: 'Boundary',
      name: boundary.side === 'inputs' ? 'Inputs' : 'Outputs',
      detail: `${portCount} port${portCount === 1 ? '' : 's'}`,
      target: { kind: 'boundary', id },
    })
    for (const pin of boundary.layout.pins) {
      const name = pinNames.get(pinConnectionKeyOf(id, pin, true)) ?? pin.address.port
      const count = connections.get(pinConnectionKeyOf(id, pin, true)) ?? 0
      const detail = `${boundary.side} boundary, ${typeDescription(pin.type)}, ${count === 0 ? 'not connected' : `${count} connection${count === 1 ? '' : 's'}`}`
      items.push({
        key: `boundary-port:${boundary.side}:${pin.portId}`,
        category: 'port',
        label: `${pin.direction === 'in' ? 'Input' : 'Output'}: ${name} of ${detail}`,
        kindLabel: pin.direction === 'in' ? 'Input' : 'Output',
        name,
        detail,
        target: { kind: 'port', nodeId: id, id: pin.portId, direction: pin.direction },
      })
    }
    for (const row of boundary.fields === undefined ? [] : boundary.layout.rows) {
      if (row.kind !== 'widget') continue
      const connected = Object.hasOwn(boundary.fields!.wired, row.valueKey)
      items.push({
        key: `widget:${id}:${row.valueKey}`,
        category: 'widget',
        label: `Row: ${row.name ?? row.label} of Inputs, ${widgetValueText(boundary.fields!.node.values[row.valueKey], row.spec)}${connected ? ', connected' : ''}`,
        kindLabel: 'Row',
        name: row.name ?? row.label,
        detail: `Inputs, ${widgetValueText(boundary.fields!.node.values[row.valueKey], row.spec)}${connected ? ', connected' : ''}`,
        target: { kind: 'widget', nodeId: id, valueKey: row.valueKey },
      })
    }
  }

  for (const link of scene.links) {
    // A hidden (collapsed-net) delivery is represented by its net tags; it
    // still counts as a pin connection above but is not a navigable link.
    if (link.hidden === true) continue
    const from = endpointName(link.from, 'out', nodes, reroutes, pinNames)
    const to = endpointName(link.to, 'in', nodes, reroutes, pinNames)
    const traits = [
      wireDescription(link, source.typeDisplayNames),
      ...(link.typeName === undefined || wireDescription(link, source.typeDisplayNames) === wireDescription(link)
        ? [] : [`(${link.typeName})`]),
      ...(link.maybeAbsent === true ? ['may be absent'] : []),
      ...(link.mismatch === true ? ['type mismatch'] : []),
    ]
    items.push({
      key: `link:${link.id}`,
      category: 'link',
      label: `Link: ${from} to ${to}${traits.length === 0 ? '' : `, ${traits.join(', ')}`}`,
      kindLabel: 'Wire',
      name: `${from} to ${to}`,
      detail: traits.join(', '),
      target: { kind: 'link', id: link.id },
    })
  }
  for (const reroute of scene.reroutes) items.push({
    key: `reroute:${reroute.id}`,
    category: 'reroute',
    label: `Reroute: ${reroute.id}${reroute.typeName === undefined ? '' : `, ${typeDescription(typeExprFromTypeId(reroute.typeName))}`}`,
    kindLabel: 'Reroute',
    name: reroute.id,
    ...(reroute.typeName === undefined ? {} : { detail: typeDescription(typeExprFromTypeId(reroute.typeName)) }),
    target: { kind: 'reroute', id: reroute.id },
  })
  for (const stub of scene.netStubs) items.push({
    key: `net:${stub.id}`,
    category: 'net',
    label: `Named net ${stub.role}: ${stub.name}${stub.typeName === undefined ? '' : `, ${typeDescription(typeExprFromTypeId(stub.typeName))}`}`,
    kindLabel: 'Named net',
    name: stub.name,
    detail: `${stub.role}${stub.typeName === undefined ? '' : `, ${typeDescription(typeExprFromTypeId(stub.typeName))}`}`,
    target: { kind: 'net', id: stub.id },
  })
  for (const group of scene.groups) {
    const count = nodesInGroup(scene, group).length
    items.push({
      key: `group:${group.id}`,
      category: 'group',
      label: `Group: ${group.title}, ${count} node${count === 1 ? '' : 's'}`,
      kindLabel: 'Group',
      name: group.title,
      detail: `${count} node${count === 1 ? '' : 's'}`,
      target: { kind: 'group', id: group.id },
    })
  }
  return items
}

const optionId = (owner: string, key: string): string =>
  `canvas-semantic-${encodeURIComponent(owner)}-${encodeURIComponent(key)}`

export function CanvasSemanticNavigator(props: {
  readonly owner: string
  readonly items: readonly CanvasSemanticItem[]
  readonly selectionVersion: number
  readonly isSelected: (target: CanvasSemanticTarget) => boolean
  readonly onActivate: (item: CanvasSemanticItem) => void
  readonly onExit: () => void
  readonly onFocusChange: (focused: boolean) => void
  readonly onActiveChange?: (item: CanvasSemanticItem | undefined) => void
  readonly activePoint?: (item: CanvasSemanticItem) => { readonly x: number; readonly y: number } | undefined
}) {
  const message = useAppMessage()
  let panel!: HTMLDivElement
  let listbox!: HTMLDivElement
  const [cursor, setCursor] = createSignal(0)
  const [focused, setFocused] = createSignal(false)
  createEffect(() => {
    if (!focused()) return
    const container = panel.offsetParent
    const stage = panel.closest<HTMLElement>('.canvas-stage')
    if (!(container instanceof HTMLElement) || stage === null) return
    const bar = stage.querySelector<HTMLElement>('.canvas-corner-bar')
    const toolbar = stage.querySelector<HTMLElement>('.canvas-stage-toolbar')
    const item = props.items[cursor()]
    const point = item === undefined ? undefined : props.activePoint?.(item)
    const place = (): void => {
      const bounds = container.getBoundingClientRect()
      const gap = Number.parseFloat(getComputedStyle(panel).paddingTop) || 0
      const top = toolbar === null ? gap : toolbar.getBoundingClientRect().bottom - bounds.top + gap
      const bottom = bar === null ? gap : bounds.bottom - bar.getBoundingClientRect().top + gap
      panel.style.bottom = `${bottom}px`
      panel.style.top = 'auto'
      panel.style.maxHeight = `${Math.max(0, bounds.height - bottom - top)}px`
      if (point !== undefined) {
        const rect = panel.getBoundingClientRect()
        if (point.x >= rect.left - gap && point.x <= rect.right + gap &&
            point.y >= rect.top - gap && point.y <= rect.bottom + gap) {
          const above = point.y - bounds.top - gap - top
          const below = bounds.height - bottom - (point.y - bounds.top + gap)
          if (above >= rect.height || above >= below) {
            panel.style.bottom = `${bounds.bottom - point.y + gap}px`
            panel.style.maxHeight = `${Math.max(0, above)}px`
          } else {
            panel.style.top = `${point.y - bounds.top + gap}px`
            panel.style.bottom = 'auto'
            panel.style.maxHeight = `${Math.max(0, below)}px`
          }
        }
      }
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(stage)
    if (container !== stage) observer.observe(container)
    if (bar !== null) observer.observe(bar)
    if (toolbar !== null) observer.observe(toolbar)
    onCleanup(() => observer.disconnect())
  })
  onCleanup(() => queueMicrotask(() => {
    props.onFocusChange(false)
    props.onActiveChange?.(undefined)
  }))
  let previousItems: readonly CanvasSemanticItem[] = []
  createEffect(() => {
    const next = props.items
    const previousKey = previousItems[untrack(cursor)]?.key
    const preserved = previousKey === undefined ? -1 : next.findIndex((item) => item.key === previousKey)
    setCursor(preserved >= 0 ? preserved : Math.min(untrack(cursor), Math.max(0, next.length - 1)))
    previousItems = next
  })
  const windowEntries = createMemo(() => {
    const items = props.items
    const half = Math.floor(CANVAS_SEMANTIC_WINDOW_SIZE / 2)
    const start = Math.min(
      Math.max(0, cursor() - half),
      Math.max(0, items.length - CANVAS_SEMANTIC_WINDOW_SIZE),
    )
    return items.slice(start, start + CANVAS_SEMANTIC_WINDOW_SIZE).map((item, offset) => ({ item, index: start + offset }))
  })
  const move = (next: number): void => {
    setCursor(Math.max(0, Math.min(next, props.items.length - 1)))
  }
  const moveCategory = (direction: -1 | 1): void => {
    const items = props.items
    if (items.length === 0) return
    const current = cursor()
    const category = items[current]?.category
    if (direction > 0) {
      const next = items.findIndex((item, index) => index > current && item.category !== category)
      if (next >= 0) move(next)
      return
    }
    let index = current - 1
    while (index >= 0 && items[index]?.category === category) index -= 1
    if (index < 0) return
    const previousCategory = items[index]!.category
    while (index > 0 && items[index - 1]?.category === previousCategory) index -= 1
    move(index)
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      props.onExit()
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (props.items.length === 0) return
    switch (event.key) {
      case 'ArrowDown': move(cursor() + 1); break
      case 'ArrowUp': move(cursor() - 1); break
      case 'Home': move(0); break
      case 'End': move(props.items.length - 1); break
      case 'PageDown': move(cursor() + CANVAS_SEMANTIC_WINDOW_SIZE); break
      case 'PageUp': move(cursor() - CANVAS_SEMANTIC_WINDOW_SIZE); break
      case 'ArrowRight': moveCategory(1); break
      case 'ArrowLeft': moveCategory(-1); break
      case 'Enter':
      case ' ':
        props.onActivate(props.items[cursor()]!)
        break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
  }
  const active = () => props.items[cursor()]
  createEffect(() => props.onActiveChange?.(focused() ? active() : undefined))
  const helpId = () => `canvas-semantic-help-${encodeURIComponent(props.owner)}`
  const selected = (target: CanvasSemanticTarget): boolean => {
    void props.selectionVersion
    return props.isSelected(target)
  }
  createEffect(() => {
    const item = active()
    if (item === undefined) return
    queueMicrotask(() => {
      if (document.activeElement === listbox) document.getElementById(optionId(props.owner, item.key))?.scrollIntoView({ block: 'nearest' })
    })
  })
  return (
    <div ref={panel} class="canvas-semantic-nav">
      <div
        class="dinkster-list-rows"
        ref={listbox}
        role="listbox"
        aria-label={message('canvas.navigator')}
        aria-describedby={helpId()}
        aria-multiselectable="true"
        aria-activedescendant={active() === undefined ? undefined : optionId(props.owner, active()!.key)}
        tabIndex={0}
        data-testid="canvas-semantic-navigator"
        onFocus={() => { setFocused(true); props.onFocusChange(true) }}
        onBlur={() => { setFocused(false); props.onFocusChange(false) }}
        onKeyDown={onKeyDown}
      >
        <For each={windowEntries()}>{(entry) => (
          <div
            class="dinkster-list-row"
            id={optionId(props.owner, entry.item.key)}
            role="option"
            aria-label={entry.item.label}
            aria-posinset={entry.index + 1}
            aria-setsize={props.items.length}
            aria-selected={selected(entry.item.target)}
            data-kind={entry.item.category}
            data-active={entry.index === cursor() ? 'true' : undefined}
            onPointerMove={(event) => {
              if (event.movementX !== 0 || event.movementY !== 0) move(entry.index)
            }}
            onClick={() => move(entry.index)}
          >
            <span class="canvas-semantic-kind">{entry.item.kindLabel}</span> {entry.item.name}
            <Show when={entry.item.detail}> <span class="dinkster-list-row-detail">{entry.item.detail}</span></Show>
          </div>
        )}</For>
      </div>
      <ProductScrollbar />
      <span id={helpId()} class="canvas-semantic-help">
        <ProductShortcutText text={message('canvas.navigator.help')} />
      </span>
    </div>
  )
}
