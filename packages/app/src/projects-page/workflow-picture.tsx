/**
 * A saved workflow drawn the way the minimap draws it: boxes, wires and
 * groups, laid out off the main thread in WorkflowSummaryWorker from the node
 * definitions the project last ran with.
 */
import { createEffect, createSignal, on, onCleanup, onMount } from 'solid-js'
import type { SchemaResolver, WidgetRegistry, WorkflowDocument } from '@dinkster/core'
import {
  canvasColorsForTheme,
  canvasPaintTokens,
  canvasTypePaintForTheme,
  defaultTokens,
  drawMinimapGraph,
} from '@dinkster/canvas'
import {
  sharedWorkflowSummaryWorker,
  type WorkflowMinimapSummary,
} from '../workflow-summary-worker.js'

export function WorkflowPicture(props: {
  readonly document: WorkflowDocument
  /** Node definitions; a node without one is drawn at its placeholder size. */
  readonly resolve: SchemaResolver
  readonly widgets?: WidgetRegistry | undefined
  readonly digest?: string | undefined
}) {
  let canvas!: HTMLCanvasElement
  const [visible, setVisible] = createSignal(typeof IntersectionObserver !== 'function')
  const [summary, setSummary] = createSignal<WorkflowMinimapSummary | undefined>(
    sharedWorkflowSummaryWorker().cachedMinimap(props.document, props.resolve, props.digest),
  )

  onMount(() => {
    let alive = true
    onCleanup(() => {
      alive = false
    })

    if (typeof IntersectionObserver === 'function') {
      const intersection = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setVisible(true)
            intersection.disconnect()
          }
        },
        { rootMargin: '200px' },
      )
      intersection.observe(canvas)
      onCleanup(() => intersection.disconnect())
    }

    const paint = () => {
      const currentSummary = summary()
      if (!currentSummary) return
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      const graphics = canvas.getContext('2d')
      if (width === 0 || height === 0 || !graphics) return
      const theme = document.documentElement.dataset['theme'] === 'light' ? 'light' : 'dark'
      const tokens = {
        ...defaultTokens,
        colors: canvasColorsForTheme(theme),
        ...canvasTypePaintForTheme(theme),
      }
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      graphics.setTransform(ratio, 0, 0, ratio, 0, 0)
      drawMinimapGraph(graphics, {
        width,
        height,
        tokens,
        nodes: currentSummary.nodes,
        groups: currentSummary.groups,
        links: currentSummary.links,
        reroutes: currentSummary.reroutes,
      })
    }

    const fonts = Promise.resolve()
      .then(() =>
        Promise.all([
          document.fonts.load(`${defaultTokens.fontSize}px ${defaultTokens.fontFamily}`),
          document.fonts.load(
            `${canvasPaintTokens.type.semiboldWeight} ${defaultTokens.titleFontSize}px ${defaultTokens.fontFamily}`,
          ),
        ]),
      )
      .catch(() => undefined)

    const repaint = () => void fonts.then(paint)

    createEffect(
      on([visible, () => props.document, () => props.resolve, () => props.digest], ([isVisible, doc, res, digest]) => {
        if (!isVisible) return
        let current = true
        onCleanup(() => {
          current = false
        })
        const cached = sharedWorkflowSummaryWorker().cachedMinimap(doc, res, digest)
        if (cached !== undefined) {
          setSummary(cached)
          return
        }
        void sharedWorkflowSummaryWorker()
          .summarizeMinimap(doc, res, { digest })
          .then((computed) => {
            if (alive && current) setSummary(computed)
          })
          .catch(() => undefined)
      }),
    )

    createEffect(on(summary, repaint))
    const observer = new ResizeObserver(repaint)
    observer.observe(canvas)
    onCleanup(() => observer.disconnect())
  })
  return <canvas ref={canvas} aria-hidden="true" />
}
