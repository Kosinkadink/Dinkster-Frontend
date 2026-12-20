import type { Viewport } from './renderer.js'
import type { Scene } from './scene.js'
import { canvasPaintTokens, type CanvasDetailLevel } from './tokens.js'

/** One bounded viewport raster for a cold zoom tier, without per-tile copies. */
export class ZoomPaintSurface {
  private cached: { surface: OffscreenCanvas; width: number; height: number; x: number; y: number; scale: number; density: number; detail: CanvasDetailLevel; scene: Scene } | undefined

  clear(): void {
    if (this.cached) this.cached.surface.width = this.cached.surface.height = 1
    this.cached = undefined
  }

  paint(
    ctx: CanvasRenderingContext2D, width: number, height: number, density: number,
    viewport: Viewport, detail: CanvasDetailLevel, scene: Scene,
    draw: (target: CanvasRenderingContext2D, view: { x: number; y: number; w: number; h: number }, scale: number) => void,
  ): void {
    const { x, y, scale } = viewport
    const pixelX = Math.round(x * density)
    const pixelY = Math.round(y * density)
    const { bleedPixels: bleed, tilePixels: size } = canvasPaintTokens.graphCache
    let cached = this.cached
    let zoom = cached === undefined ? 1 : scale / cached.scale
    if (cached === undefined || cached.scene !== scene || cached.density !== density || cached.detail !== detail ||
        cached.width !== width || cached.height !== height ||
        zoom < 0.5 || zoom > 2 || cached.surface.getContext('2d')!.isContextLost() ||
        cached.x * zoom + pixelX > 0 || cached.y * zoom + pixelY > 0 ||
        (cached.x + cached.surface.width) * zoom + pixelX < width ||
        (cached.y + cached.surface.height) * zoom + pixelY < height) {
      // An expanding world view needs spare edges; zoom-in fills avoid that extra paint.
      const padding = bleed + (zoom < 1 ? size / 2 : 0)
      const left = -pixelX - padding
      const top = -pixelY - padding
      const surface = cached?.surface ?? new OffscreenCanvas(width + padding * 2, height + padding * 2)
      surface.width = width + padding * 2
      surface.height = height + padding * 2
      const paint = surface.getContext('2d')! as unknown as CanvasRenderingContext2D
      paint.setTransform(density * scale, 0, 0, density * scale, -left, -top)
      draw(paint, { x: left / (density * scale), y: top / (density * scale),
        w: surface.width / (density * scale), h: surface.height / (density * scale) }, scale)
      cached = this.cached = { surface, width, height, x: left, y: top, scale, density, detail, scene }
      zoom = 1
    }
    ctx.drawImage(cached.surface, pixelX + cached.x * zoom, pixelY + cached.y * zoom,
      cached.surface.width * zoom, cached.surface.height * zoom)
  }
}
