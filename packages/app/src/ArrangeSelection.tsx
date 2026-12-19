import { createEffect, createSignal, onCleanup } from 'solid-js'
import Check from 'lucide-solid/icons/check'
import { boundarySceneId, type CanvasRenderer, type Scene } from '@dinkster/canvas'
import { t, type CommandInvocation, type MenuItem } from '@dinkster/core'
import { ProductButton, ProductDialog, ProductSlider } from '@dinkster/ui'
import { type ArrangeAction, type arrangement } from './arrange.js'
import { useAppMessage } from './locale.js'

type Layout = ReturnType<typeof arrangement>
type Plan = ReturnType<Layout['plan']>

export function arrangeMenu(count: number): MenuItem {
  const row = (name: string) => ({ id: `core.arrange.${name}`, label: t(`arrange.${name}`) })
  const action = (name: ArrangeAction): MenuItem => ({
    ...row(name), action: { kind: 'host', action: 'arrange', params: name },
  })
  const needs = (minimum: number) => count >= minimum ? {} : {
    disabled: true, keepWhenDisabled: true, disabledReason: t('arrange.minimum', { count: minimum }),
  }
  return {
    id: 'core.arrange', label: t('arrange.selection'), children: [
      { ...row('align'), ...needs(2), children: [action('left'), action('centerX'), action('right'), action('top'), action('centerY'), action('bottom')] },
      { ...row('distribute'), ...needs(3), children: [action('horizontal'), action('vertical')] },
      { ...action('tidy'), ...needs(2) },
    ],
  }
}

export function arrangementCommand(graphId: string, { nodes, reroutes, boundary, groups }: Plan): CommandInvocation {
  // The plan already includes every carried member. Resizing the frames separately
  // avoids applying a second group-drag translation to their unselected members.
  const positions = (points: Plan['nodes']) => Object.fromEntries(Array.from(points, ([id, { x, y }]) => [id, { x, y }] as const))
  const move = { command: 'selection.move', params: {
    graphId, nodes: positions(nodes), preserveMembership: true,
    ...(reroutes.size ? { reroutes: positions(reroutes) } : {}),
    ...(boundary.size ? { boundary: positions(boundary) } : {}),
  } }
  const frames = Array.from(groups, ([groupId, bounds]) => ({
    command: 'view.setGroupBounds', params: { graphId, groupId, bounds: { ...bounds } },
  }))
  return frames.length ? { command: 'batch', params: { invocations: [move, ...frames] } } : move
}

export interface TidyPreview {
  readonly layout: Layout
  readonly scene: Scene
  readonly renderer: CanvasRenderer
  readonly current: () => boolean
  readonly commit: (plan: Plan) => void
}

export function TidySpacing(props: { preview: TidyPreview; close: () => void }) {
  const message = useAppMessage()
  const [gap, setGap] = createSignal(48)
  const { layout, scene, renderer, current, commit } = props.preview
  createEffect(() => {
    if (!current()) return props.close()
    const plan = layout.plan('tidy', gap())
    const offsets = new Map<string, { dx: number; dy: number; groupSize?: { width: number; height: number } }>()
    const offset = (item: { id: string; x: number; y: number }, pos?: { x: number; y: number }) => {
      if (pos) offsets.set(item.id, { dx: pos.x - item.x, dy: pos.y - item.y })
    }
    for (const node of scene.nodes) offset(node, plan.nodes.get(node.id))
    for (const dot of scene.reroutes) offset(dot, plan.reroutes.get(dot.id))
    for (const panel of scene.boundaryNodes) offset({ ...panel, id: boundarySceneId(panel.side) }, plan.boundary.get(panel.side))
    for (const group of scene.groups) {
      const bounds = plan.groups.get(group.id)
      if (bounds) offsets.set(group.id, { dx: bounds.x - group.x, dy: bounds.y - group.y, groupSize: bounds })
    }
    for (const item of [...scene.nodes, ...scene.reroutes, ...scene.groups]) {
      const parent = item.source && offsets.get(item.source.frameId)
      if (parent) offsets.set(item.id, parent)
    }
    renderer.setOverlay({ ...renderer.getOverlay(), dragOffsets: offsets })
    onCleanup(() => {
      const { dragOffsets, ...rest } = renderer.getOverlay()
      if (dragOffsets === offsets) renderer.setOverlay(rest)
    })
  })
  return <ProductDialog title={message('arrange.tidy')} modalId="tidy" size="confirmation" onDismiss={props.close}
    action={<ProductButton icon={Check} intent="add" fill="solid" onClick={() => {
      props.close()
      if (current()) commit(layout.plan('tidy', gap()))
    }}>{message('common.apply')}</ProductButton>}>
    <span>{message('arrange.spacing', { gap: gap() })}</span>
    <ProductSlider min={0} max={192} value={gap()} onInput={setGap} ariaLabel={message('arrange.gap')} />
  </ProductDialog>
}
