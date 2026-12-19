import { canvasPaintTokens, type DesignTokens } from './tokens.js'

/** World units. Reuse the painter's wrapped height rather than measuring text on pointer moves. */
export class TextBoxScroll {
  top = 0
  gutter = 0
  private value: unknown
  private width = 0
  private content = 0
  private track = 0
  private x = 0
  private y = 0

  prepare(value: unknown, x: number, y: number, width: number, track: number, gutter: number): number {
    this.x = x
    this.y = y
    this.track = track
    this.gutter = gutter
    if (value !== this.value || width !== this.width) this.top = 0
    this.value = value
    this.width = width
    this.top = Math.min(this.top, this.max)
    return this.top
  }

  measure(content: number): void {
    this.content = content
  }

  contains(x: number, y: number): boolean {
    return x >= this.x && x <= this.x + this.width && y >= this.y && y <= this.y + this.track
  }

  get max(): number { return Math.max(0, this.content - this.track) }
  get thumbHeight(): number {
    return Math.min(this.track, Math.max(canvasPaintTokens.widget.scrollbarMinThumb, this.track * this.track / this.content))
  }
  get thumbTop(): number { return this.max === 0 ? 0 : this.top / this.max * (this.track - this.thumbHeight) }

  constructor(private readonly repaint: () => void) {}

  set(top: number): void {
    const next = Math.max(0, Math.min(this.max, top))
    if (next === this.top) return
    this.top = next
    this.repaint()
  }

  drag(x: number, startY: number): ((worldY: number) => void) | undefined {
    if (!this.contains(x, startY) || x < this.x + this.width - this.gutter) return
    const y = startY - this.y
    const ratio = this.max / (this.track - this.thumbHeight)
    if (y < this.thumbTop || y > this.thumbTop + this.thumbHeight) this.set((y - this.thumbHeight / 2) * ratio)
    const start = this.top
    return (worldY) => this.set(start + (worldY - startY) * ratio)
  }

  wheel(event: WheelEvent, tokens: DesignTokens, scale: number): void {
    const unit = event.deltaMode === 1 ? tokens.multilineText.lineHeight : event.deltaMode === 2 ? this.track : 1 / scale
    this.set(this.top + event.deltaY * unit)
  }
}
