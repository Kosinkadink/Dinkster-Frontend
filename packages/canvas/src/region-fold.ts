import { GROUP_HEADER_HEIGHT, type Scene, type SceneNode } from './scene.js'
import { canvasPaintTokens } from './tokens.js'

const motion = canvasPaintTokens.motion

export function frameRows(node: SceneNode, pins: SceneNode['layout']['pins'], width: number) {
  return node.layout.rows.map(row => {
    if (row.kind !== 'widget' || !row.repeatPin) return row
    const index = pins.findIndex(pin => pin.direction === row.repeatPin!.side && pin.portId === row.repeatPin!.port)
    return index < 0 ? row : { ...row, y: row.y + pins[index]!.y - node.layout.pins[index]!.y,
      inset: row.inset + (row.repeatPin.side === 'out' ? width - node.layout.width : 0) }
  })
}

/** Projection removes the body in one step. Retain it for paint only, so hits,
 * selection and the next command always see the committed scene. */
export class RegionFold {
  private readonly contents = {
    nodes: new Set<string>(), groups: new Set<string>(), links: new Set<string>(),
    reroutes: new Set<string>(), netStubs: new Set<string>(), boundaryNodes: new Set<string>(),
  }
  readonly members = this.contents.nodes
  private readonly links
  readonly closedFrame
  private readonly closedGroup
  private readonly initial: number
  private readonly initialOpacity: number
  openness: number
  opacity: number
  frame: SceneNode | undefined
  private clipRect!: { x: number; y: number; width: number; height: number }

  static change(before: Scene, after: Scene, now: number, active?: RegionFold): RegionFold | undefined {
    if (before.graphId !== after.graphId) return undefined
    const groups = new Map(before.groups.map(group => [group.id, group]))
    for (const group of after.groups) {
      const old = groups.get(group.id)
      if (old && Boolean(old.folded) !== Boolean(group.folded))
        return new RegionFold(before, after, now, group.id, false, !group.folded, active)
    }
    if (before.nodes.some(node => node.regionKind) || after.nodes.some(node => node.regionKind)) {
      const nodes = new Map(before.nodes.map(node => [node.id, node]))
      for (const node of after.nodes) {
        const old = nodes.get(node.id)
        if (old?.regionKind && node.regionKind && old.node.type === node.node.type && Boolean(old.frame) !== Boolean(node.frame))
          return new RegionFold(before, after, now, node.id, true, Boolean(node.frame), active)
      }
    }
    return active
  }

  private readonly open: Scene
  private constructor(before: Scene, after: Scene, private readonly started: number,
    readonly id: string, isFrame: boolean, private readonly opening: boolean, active?: RegionFold) {
    this.open = opening ? after : before
    const closed = opening ? before : after
    this.closedFrame = isFrame ? closed.nodes.find(node => node.id === id) : undefined
    this.closedGroup = isFrame ? undefined : closed.groups.find(group => group.id === id)
    this.links = new Map(closed.links.map(link => [link.id, link]))
    const reversing = active?.id === id
    this.initial = this.openness = reversing ? active.openness : opening ? 0 : 1
    this.initialOpacity = this.opacity = reversing ? active.opacity : this.initial
    for (const kind of ['nodes', 'groups', 'links', 'reroutes', 'netStubs'] as const) {
      const kept = new Set(closed[kind].map(item => item.id))
      for (const item of this.open[kind]) if (!kept.has(item.id)) {
        this.contents[kind].add(item.id)
      }
    }
    for (const panel of this.open.boundaryNodes) {
      if (!closed.boundaryNodes.some(other => other.side === panel.side)) this.contents.boundaryNodes.add(panel.side)
    }
  }

  clip(ctx: CanvasRenderingContext2D, kind: keyof RegionFold['contents'], id: string): boolean {
    if (!this.contents[kind].has(id)) return false
    const { x, y, width, height } = this.clipRect
    ctx.save()
    ctx.beginPath()
    ctx.rect(x, y, width, height)
    ctx.clip()
    return true
  }

  sample(now: number): Scene | undefined {
    const elapsed = now - this.started
    if (elapsed >= Math.max(motion.fold, motion.foldRowsDelay + motion.foldRows)) return undefined
    const progress = motion.sample(elapsed / motion.fold)
    this.openness = this.initial + (Number(this.opening) - this.initial) * progress
    this.opacity = this.opening ? this.initialOpacity + (1 - this.initialOpacity) * progress
      : this.initialOpacity * (1 - motion.sample((elapsed - motion.foldRowsDelay) / motion.foldRows))
    const mix = (a: number, b: number) => a + (b - a) * this.openness
    const groups = this.open.groups.map(group => {
      const bar = this.closedGroup
      if (!bar || group.id !== bar.id) return group
      const width = mix(bar.width, group.width)
      const height = mix(bar.height, group.height)
      this.clipRect = { x: group.x, y: group.y + GROUP_HEADER_HEIGHT, width, height: height - GROUP_HEADER_HEIGHT }
      return { ...group, width, height }
    })
    const nodes = this.open.nodes.map(node => {
      const closed = this.closedFrame
      if (!closed || node.id !== closed.id || !node.frame) return node
      const width = mix(closed.layout.width, node.layout.width)
      const height = mix(closed.layout.height, node.layout.height)
      const y = mix(closed.y, node.y)
      const top = node.layout.headerHeight + node.frame.stripHeight
      const { wallWidth, footHeight } = canvasPaintTokens.region
      this.clipRect = { x: node.x + wallWidth, y: y + top, width: Math.max(0, width - 2 * wallWidth),
        height: Math.max(0, height - top - footHeight) }
      const pins = node.layout.pins.map(pin => {
        if (pin.repeatControl) return { ...pin, x: pin.repeatControl === 'round' ? wallWidth : width - wallWidth }
        const end = closed.layout.pins.find(other => other.direction === pin.direction && other.portId === pin.portId)
        const x = end?.x ?? (pin.direction === 'in' ? 0 : closed.layout.width)
        const pinY = mix(end?.y ?? closed.layout.headerHeight / 2, pin.y)
        const inset = wallWidth * Math.min(1, Math.max(0, (pinY - node.layout.headerHeight) / (node.frame!.stripHeight || node.layout.headerHeight)))
        return { ...pin, y: pinY,
          ...(pin.x === undefined ? {} : { x: mix(x, pin.x) }),
          ...(pin.innerX === undefined ? {} : { innerX: pin.direction === 'in' ? inset : width - inset }) }
      })
      const header = node.frame.header
      this.frame = { ...node, y, frame: { ...node.frame,
        ...(header && { header: { ...header, x: header.x * this.openness, width: mix(closed.layout.width, header.width) } }) },
        layout: { ...node.layout, width, height, pins, rows: frameRows(node, pins, width) } }
      return this.frame
    })
    // Keep the lead on its socket until the moving edge covers it, then
    // carry it along that edge to the folded header.
    const lead = (barX: number, barY: number, pinX: number, pinY: number) => {
      const { x, y, width, height } = this.clipRect
      if (!this.closedGroup || pinY <= y || barX === pinX && barY === pinY)
        return { x: mix(barX, pinX), y: mix(barY, pinY) }
      if (pinY <= y + height) return { x: pinX, y: pinY }
      const edge = barX === x ? x : x + width
      const turn = Math.min(GROUP_HEADER_HEIGHT / 2, (pinY - y) / 2)
      if (height <= turn) return { x: edge, y: barY + (y + turn - barY) * height / turn }
      return { x: edge + (pinX - edge) * (height - turn) / (pinY - y - turn), y: y + height }
    }
    const links = this.open.links.map(link => {
      const end = this.links.get(link.id)
      if (!end || end.x1 === link.x1 && end.x2 === link.x2 && end.y1 === link.y1 && end.y2 === link.y2) return link
      const from = lead(end.x1, end.y1, link.x1, link.y1)
      const to = lead(end.x2, end.y2, link.x2, link.y2)
      return { ...link, x1: from.x, y1: from.y, x2: to.x, y2: to.y }
    })
    return { ...this.open, groups, nodes, links }
  }
}
