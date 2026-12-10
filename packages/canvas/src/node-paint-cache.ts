type PaintCommand =
  | { method: PropertyKey; values: unknown[] }
  | { setter: PropertyKey; value: unknown }

const MAX_COMMANDS = 64 * 1024
const MAX_ENTRIES = 128

function record(ctx: CanvasRenderingContext2D, draw: (target: CanvasRenderingContext2D) => void): PaintCommand[] | undefined {
  let commands: PaintCommand[] | undefined = []
  const append = (command: PaintCommand): void => {
    if (commands === undefined) return
    if (commands.length === MAX_COMMANDS) commands = undefined
    else commands.push(command)
  }
  draw(new Proxy(ctx, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target)
      if (typeof value !== 'function') return value
      return (...values: unknown[]) => {
        if (typeof key !== 'string' || !/^(get|measure|isPoint|create)/.test(key)) {
          append({ method: key, values: values.map(value => Array.isArray(value) ? [...value] : value) })
        }
        return Reflect.apply(value, target, values)
      }
    },
    set(target, key, value: unknown) {
      // CanvasPattern transforms can change after recording, unlike scalar paint state.
      if (typeof CanvasPattern !== 'undefined' && value instanceof CanvasPattern) commands = undefined
      append({ setter: key, value })
      return Reflect.set(target, key, value, target)
    },
  }))
  return commands
}

/** Reuse native drawing commands, not raster pixels or a pruned paint program. */
export class NodePaintCache {
  private readonly entries = new Map<string, readonly PaintCommand[]>()
  private commands = 0

  clear(): void {
    this.entries.clear()
    this.commands = 0
  }

  /** Entries are stationary world-coordinate paint programs for one tile transform. */
  paint(ctx: CanvasRenderingContext2D, id: string, tileTransform: DOMMatrix, draw: (target: CanvasRenderingContext2D) => void): void {
    const m = tileTransform
    const key = JSON.stringify([id, m.a, m.b, m.c, m.d, m.e, m.f, ctx.canvas.width, ctx.canvas.height, ctx.lineCap, ctx.lineJoin])
    const cached = this.entries.get(key)
    if (cached) {
      for (const command of cached) {
        if ('setter' in command) Reflect.set(ctx, command.setter, command.value, ctx)
        else Reflect.apply(Reflect.get(ctx, command.method, ctx), ctx, command.values)
      }
      return
    }
    const commands = record(ctx, draw)
    if (commands === undefined) return
    while (this.entries.size >= MAX_ENTRIES || this.commands + commands.length > MAX_COMMANDS) {
      const oldest = this.entries.keys().next().value!
      this.commands -= this.entries.get(oldest)!.length
      this.entries.delete(oldest)
    }
    this.entries.set(key, commands)
    this.commands += commands.length
  }
}
