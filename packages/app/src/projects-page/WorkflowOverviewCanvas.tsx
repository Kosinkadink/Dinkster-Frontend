import { onCleanup, onMount } from 'solid-js'
import { canvasColorsForTheme, canvasPaintTokens, defaultTokens, drawMinimapGraph } from '@dinkster/canvas'
import type { WorkflowOverview } from '../desktop-bridge.js'

/** Paint only the native projection. Never construct an editor, schema resolver or document cache. */
export function WorkflowOverviewCanvas(props: { graph: WorkflowOverview }) {
  let canvas!: HTMLCanvasElement
  onMount(() => {
    const draw = () => {
      const ctx = canvas.getContext('2d')
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      if (!ctx || !width || !height) return
      const ratio = window.devicePixelRatio
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      const theme = document.documentElement.dataset['theme'] === 'light' ? 'light' : 'dark'
      const tokens = { ...defaultTokens, colors: canvasColorsForTheme(theme) }
      // A dialog can show small graphs at full size instead of corner-minimap scale.
      const unit = 1 / canvasPaintTokens.minimap.maxScale
      const nodes = props.graph.nodes.map(({ x, y, label }) => ({
        x: x * unit, y: y * unit, label, titleLine: false,
        width: tokens.nodeMinWidth * unit, height: tokens.headerHeight * 2 * unit,
      }))
      const links = props.graph.links.map(({ from, to }) => {
        const a = nodes[from]!
        const b = nodes[to]!
        return { from: { x: a.x + a.width, y: a.y + a.height / 2 }, to: { x: b.x, y: b.y + b.height / 2 } }
      })
      const fit = drawMinimapGraph(ctx, { width, height, tokens, nodes, links })
      if (!fit) return
      ctx.fillStyle = tokens.colors.title
      ctx.font = `${tokens.titleFontSize}px ${tokens.fontFamily}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      for (const node of nodes) {
        if (node.height * fit.scale < tokens.titleFontSize) continue
        ctx.fillText(node.label, fit.offsetX + (node.x + node.width / 2) * fit.scale,
          fit.offsetY + (node.y + node.height / 2) * fit.scale, node.width * fit.scale - tokens.fontSize)
      }
    }
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    onCleanup(() => { observer.disconnect(); canvas.width = 0 })
  })
  return <canvas ref={canvas} role="img" aria-label={props.graph.nodes.map(node => node.label).join(', ')} onContextMenu={event => event.preventDefault()} />
}
