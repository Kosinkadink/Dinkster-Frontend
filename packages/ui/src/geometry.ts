import { createRenderEffect, type Accessor, type JSX } from 'solid-js'

const measurements = [
  'left', 'top', 'right', 'bottom', 'width', 'height',
  'min-width', 'min-height', 'max-width', 'max-height', 'margin-left', 'margin-right',
  'margin-top', 'padding-left', 'transform', 'transform-origin', 'clip-path',
  'grid-column', 'grid-row', 'flex', 'opacity',
] as const satisfies readonly (keyof JSX.CSSProperties)[]

const variables = [
  '--tab-drag-width', '--panel-content-width', '--panel-content-height', '--panel-content-opacity',
  '--panel-content-offset', '--canvas-fixes-width', '--canvas-grid-spacing',
  '--canvas-grid-radius', '--viewer-split', '--viewer-video-aspect',
  '--viewer-mark-a-left', '--viewer-mark-a-right', '--viewer-mark-a-top',
  '--viewer-mark-b-left', '--viewer-mark-b-right', '--viewer-mark-b-top',
  '--node-editor-picture-height', '--node-output-caption-height',
  '--node-output-caption-inset', '--node-output-strip-height', '--node-value-heading-left',
  '--title-height', '--dinkster-canvas-title-size',
  '--box-label', '--box-padding', '--box-scrollbar-width',
  '--box-scrollbar-inset', '--box-edge-left', '--box-edge-top',
  '--box-edge-width', '--box-edge-height', '--box-edge-radius',
  '--dinkster-canvas-text-size', '--canvas-line-height', '--canvas-text-padding', '--canvas-radius',
] as const

/**
 * Runtime values from screen measurements, canvas projections (tokens times
 * zoom), or animation progress. Never colors or fixed design values.
 */
export type ProductGeometry = Pick<JSX.CSSProperties, typeof measurements[number]>
  & Partial<Record<typeof variables[number], string | number | undefined>>

const allowed = new Set<string>([...measurements, ...variables])

declare module 'solid-js' {
  namespace JSX {
    interface Directives {
      productGeometry: ProductGeometry | undefined
    }
  }
}

/** Preserve element identity and clear measurements when their owner changes. */
export function productGeometry(element: HTMLElement, value: Accessor<ProductGeometry | undefined>): void {
  let previous: ProductGeometry = {}
  createRenderEffect(() => {
    const next = value() ?? {}
    for (const key of Object.keys(previous)) {
      if (!(key in next)) element.style.removeProperty(key)
    }
    for (const [key, measurement] of Object.entries(next)) {
      if (!allowed.has(key)) throw new Error(`Not a product geometry measurement: ${key}`)
      if (measurement === previous[key as keyof ProductGeometry]) continue
      if (measurement === undefined) element.style.removeProperty(key)
      else element.style.setProperty(key, String(measurement))
    }
    previous = next
  })
}
