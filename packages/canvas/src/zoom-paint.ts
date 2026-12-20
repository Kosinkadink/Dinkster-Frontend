import type { Scene } from './scene.js'
import type { CanvasDetailLevel } from './tokens.js'

/** Retain a transparent native graph pass without a second graph paint. */
export class ZoomPaintSurface {
  private cached: { image: ImageBitmap; scene: Scene; detail: CanvasDetailLevel; scale: number; densityX: number; densityY: number; x: number; y: number; width: number; height: number } | undefined
  private pending = false
  private generation = 0

  clear(): void {
    this.generation++
    this.cached?.image.close()
    this.cached = undefined
  }

  paint(ctx: CanvasRenderingContext2D, width: number, height: number, densityX: number, densityY: number, scale: number,
    detail: CanvasDetailLevel, scene: Scene, draw: () => void): void {
    const transform = ctx.getTransform()
    const cached = this.cached
    const zoom = cached === undefined ? 1 : scale / cached.scale
    const x = transform.e - (cached?.x ?? 0) * zoom
    const y = transform.f - (cached?.y ?? 0) * zoom
    if (cached !== undefined && cached.scene === scene && cached.detail === detail &&
        cached.width === width && cached.height === height && cached.densityX === densityX && cached.densityY === densityY &&
        zoom >= 0.5 && zoom <= 2 && x <= 0 && y <= 0 &&
        x + width * zoom >= width && y + height * zoom >= height) {
      ctx.save()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.drawImage(cached.image, x, y, width * zoom, height * zoom)
      ctx.restore()
      return
    }
    draw()
    if (this.pending) return
    const generation = this.generation
    this.pending = true
    void createImageBitmap(ctx.canvas).then(image => {
      this.pending = false
      if (generation !== this.generation) { image.close(); return }
      this.cached?.image.close()
      this.cached = { image, scene, detail, scale, densityX, densityY, x: transform.e, y: transform.f, width, height }
    }, () => { this.pending = false })
  }
}
