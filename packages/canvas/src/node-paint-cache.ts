export interface PaintBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface CachedNodePaint {
  id: string
  x: number
  y: number
  width: number
  height: number
  moving: boolean
  opaque: boolean
  cornerRadius: number
}

const MAX_IMAGE_PIXELS = 8 * 1024 * 1024
const MAX_ENTRIES = 128
const geometry = new Set(['rect', 'roundRect', 'moveTo', 'lineTo', 'bezierCurveTo', 'quadraticCurveTo', 'arc', 'arcTo', 'closePath', 'ellipse'])
const paints = new Set(['fill', 'stroke', 'fillText', 'strokeText', 'fillRect', 'strokeRect', 'drawImage', 'clearRect', 'putImageData'])
const stateOnly = new Set(['save', 'restore', 'translate', 'rotate', 'scale', 'transform', 'setTransform', 'resetTransform', 'setLineDash'])
const stateKeys = [
  'direction', 'fillStyle', 'filter', 'font', 'fontKerning', 'fontStretch', 'fontVariantCaps',
  'globalAlpha', 'globalCompositeOperation', 'imageSmoothingEnabled', 'imageSmoothingQuality',
  'letterSpacing', 'lineCap', 'lineDashOffset', 'lineJoin', 'lineWidth', 'miterLimit',
  'shadowBlur', 'shadowColor', 'shadowOffsetX', 'shadowOffsetY', 'strokeStyle', 'textAlign',
  'textBaseline', 'textRendering', 'wordSpacing',
] as const

type Command =
  | { method: string; values: unknown[]; bounds: PaintBounds | undefined }
  | { setter: PropertyKey; value: unknown }

interface Entry {
  x: number
  y: number
  commands: Command[]
  movingCommands: Command[]
  image: OffscreenCanvas | undefined
  interior: Path2D | undefined
  interiorBoxes: PaintBounds[]
  pixels: number
  variantKey: string | undefined
  variant: Command[]
}

function replay(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, commands: readonly Command[]): void {
  for (const command of commands) {
    if ('setter' in command) Reflect.set(ctx, command.setter, command.value, ctx)
    else Reflect.apply(Reflect.get(ctx, command.method, ctx), ctx, command.values)
  }
}

function intersects(a: PaintBounds, b: PaintBounds): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY
}

function contains(a: PaintBounds, b: PaintBounds): boolean {
  return b.minX >= a.minX && b.maxX <= a.maxX && b.minY >= a.minY && b.maxY <= a.maxY
}

function deviceBox(matrix: DOMMatrix, x: number, y: number, width: number, height: number): PaintBounds {
  const points = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]]
  return devicePoints(matrix, points)
}

function devicePoints(matrix: DOMMatrix, points: readonly (readonly number[])[]): PaintBounds {
  const xs = points.map(([x = 0, y = 0]) => matrix.a * x + matrix.c * y + matrix.e)
  const ys = points.map(([x = 0, y = 0]) => matrix.b * x + matrix.d * y + matrix.f)
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) }
}

function record(ctx: CanvasRenderingContext2D, draw: (target: CanvasRenderingContext2D) => void): Command[] {
  const commands: Command[] = []
  // The caller's current path is unknown until the first beginPath.
  let pathBounds: PaintBounds | null | undefined
  let pathParts = 0
  let simpleStroke = false
  const boundsFor = (method: string, values: unknown[]): PaintBounds | undefined => {
    const matrix = ctx.getTransform()
    const numbers = values as number[]
    const [x = 0, y = 0, w = 0, h = 0] = numbers
    const box = (x: number, y: number, w: number, h: number) => deviceBox(matrix, x, y, w, h)
    if (method === 'beginPath') { pathBounds = null; pathParts = 0; simpleStroke = false }
    if (geometry.has(method)) {
      if (method !== 'closePath') {
        pathParts++
        simpleStroke = pathParts === 1 && (
          method === 'rect' || method === 'roundRect' ||
          (method === 'arc' && Math.abs((numbers[4] ?? 0) - h) >= Math.PI * 2) ||
          (method === 'ellipse' && Math.abs((numbers[6] ?? 0) - (numbers[5] ?? 0)) >= Math.PI * 2)
        )
      }
      let added: PaintBounds | undefined
      if (method === 'rect' || method === 'roundRect') added = box(x, y, w, h)
      else if (method === 'arc') added = box(x - w, y - w, w * 2, w * 2)
      else if (method === 'ellipse') {
        const radius = Math.max(w, h)
        added = box(x - radius, y - radius, radius * 2, radius * 2)
      } else if (method === 'arcTo') pathBounds = undefined
      else if (method !== 'closePath') {
        const points: number[][] = []
        for (let i = 0; i < numbers.length; i += 2) points.push([numbers[i]!, numbers[i + 1]!])
        added = devicePoints(matrix, points)
      }
      if (added && pathBounds !== undefined) pathBounds = pathBounds ? {
        minX: Math.min(pathBounds.minX, added.minX), minY: Math.min(pathBounds.minY, added.minY),
        maxX: Math.max(pathBounds.maxX, added.maxX), maxY: Math.max(pathBounds.maxY, added.maxY),
      } : added
    }
    let bounds: PaintBounds | null | undefined
    if ((method === 'fill' || method === 'stroke') && !(values[0] instanceof Path2D)) bounds = pathBounds
    if (method === 'fillRect' || method === 'strokeRect') bounds = box(x, y, w, h)
    if ((method === 'fillText' || method === 'strokeText') && values.length === 3) {
      const metrics = ctx.measureText(String(values[0]))
      const [, textX, textY] = values as [string, number, number]
      bounds = box(textX - metrics.actualBoundingBoxLeft, textY - metrics.actualBoundingBoxAscent,
        metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight,
        metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent)
    }
    // Effects and nonlocal compositing can affect pixels beyond the geometry.
    if (!bounds || ctx.filter !== 'none' || ctx.shadowBlur !== 0 || ctx.shadowOffsetX !== 0 ||
      ctx.shadowOffsetY !== 0 || ctx.globalCompositeOperation !== 'source-over') return undefined
    const strokeFactor = method === 'strokeRect' || (method === 'stroke' && simpleStroke) ? Math.SQRT2 / 2 : Math.max(1, ctx.miterLimit)
    const scale = matrix.b === 0 && matrix.c === 0 ? Math.max(Math.abs(matrix.a), Math.abs(matrix.d)) : Math.hypot(matrix.a, matrix.b, matrix.c, matrix.d)
    const pad = (method.startsWith('stroke') ? ctx.lineWidth * strokeFactor * scale : 0) + 2
    const padded = { minX: bounds.minX - pad, minY: bounds.minY - pad, maxX: bounds.maxX + pad, maxY: bounds.maxY + pad }
    return Object.values(padded).every(Number.isFinite) ? padded : undefined
  }
  draw(new Proxy(ctx, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target)
      if (typeof value !== 'function' || typeof key !== 'string') return value
      return (...values: unknown[]) => {
        if (!/^(get|measure|isPoint|create)/.test(key)) {
          // setLineDash and roundRect may receive caller-owned arrays.
          const captured = values.map(value => Array.isArray(value) ? [...value] : value)
          commands.push({ method: key, values: captured, bounds: boundsFor(key, captured) })
        }
        return Reflect.apply(value, target, values)
      }
    },
    set(target, key, value: unknown) {
      commands.push({ setter: key, value })
      return Reflect.set(target, key, value, target)
    },
  }))
  return commands
}

function prune(commands: readonly Command[], selected: boolean[]): Command[] {
  const stack: { start: number; end?: number }[] = []
  const blocks: { start: number; end: number }[] = []
  const clipBlocks = new Map<number, { start: number; end?: number }>()
  for (let i = 0; i < commands.length; i++) {
    const command = commands[i]!
    if ('setter' in command) continue
    if (command.method === 'save') stack.push({ start: i })
    else if (command.method === 'restore') {
      const block = stack.pop()
      if (block) { block.end = i; blocks.push({ start: block.start, end: i }) }
    } else if (command.method === 'clip' && stack.length) clipBlocks.set(i, stack[stack.length - 1]!)
  }
  for (const [index, block] of clipBlocks) {
    if (block.end !== undefined && !commands.some((command, i) =>
      i > index && i < block.end! && selected[i] && 'method' in command &&
      (paints.has(command.method) || (!geometry.has(command.method) && !stateOnly.has(command.method) &&
        command.method !== 'beginPath' && command.method !== 'clip')))) selected[index] = false
  }
  // Canvas paths are not part of save/restore. Keep the final path even if it
  // is not painted, since the next node inherits it.
  let pathNeeded = true
  for (let i = commands.length - 1; i >= 0; i--) {
    const command = commands[i]!
    if ('setter' in command) continue
    if (command.method === 'beginPath') { selected[i] &&= pathNeeded; pathNeeded = false }
    else if (geometry.has(command.method)) selected[i] &&= pathNeeded
    else if (selected[i] && ['fill', 'stroke', 'clip'].includes(command.method) && !(command.values[0] instanceof Path2D)) pathNeeded = true
    else if (selected[i] && !stateOnly.has(command.method) && !paints.has(command.method)) pathNeeded = true
  }
  for (const block of blocks) {
    if (!commands.some((command, i) => i > block.start && i < block.end && selected[i] &&
      'method' in command && !stateOnly.has(command.method))) {
      for (let i = block.start; i <= block.end; i++) selected[i] = false
    }
  }
  const compiled: Command[] = []
  const pending = new Map<PropertyKey, Command>()
  for (let i = 0; i < commands.length; i++) {
    if (!selected[i]) continue
    const command = commands[i]!
    if ('setter' in command) { pending.set(command.setter, command); continue }
    // Flush before path geometry too: a transform's effect on a path is
    // permanent, even if a later restore discards that transform.
    if (command.method === 'restore') pending.clear()
    else { compiled.push(...pending.values()); pending.clear() }
    compiled.push(command)
  }
  compiled.push(...pending.values())
  let known = new Map<PropertyKey, unknown>()
  const saved: Map<PropertyKey, unknown>[] = []
  return compiled.filter(command => {
    if ('method' in command) {
      if (command.method === 'save') saved.push(new Map(known))
      else if (command.method === 'restore') known = saved.pop() ?? new Map()
      else if (command.method === 'reset') known.clear()
      return true
    }
    if (known.has(command.setter) && Object.is(known.get(command.setter), command.value)) return false
    known.set(command.setter, command.value)
    return true
  })
}

export class NodePaintCache {
  private readonly entries = new Map<string, Entry>()
  private pixels = 0

  private reserve(pixels: number): void {
    while (this.entries.size >= MAX_ENTRIES || this.pixels + pixels > MAX_IMAGE_PIXELS) {
      const oldestKey = this.entries.keys().next().value!
      const oldest = this.entries.get(oldestKey)!
      if (oldest.image) { oldest.image.width = 0; oldest.image.height = 0 }
      this.pixels -= oldest.pixels
      this.entries.delete(oldestKey)
    }
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      if (entry.image) { entry.image.width = 0; entry.image.height = 0 }
    }
    this.entries.clear()
    this.pixels = 0
  }

  /** Damage bounds use device-pixel coordinates, like the recorded paint bounds. */
  paint(ctx: CanvasRenderingContext2D, node: CachedNodePaint, damage: readonly PaintBounds[], draw: (target: CanvasRenderingContext2D) => void): void {
    const matrix = ctx.getTransform()
    const pixels = ctx.canvas.width * ctx.canvas.height
    if (pixels > MAX_IMAGE_PIXELS || pixels === 0) { draw(ctx); return }
    const key = JSON.stringify([node.id, matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f,
      ctx.canvas.width, ctx.canvas.height, ctx.lineCap, ctx.lineJoin, node.moving, node.opaque,
      node.width, node.height, node.cornerRadius, ...(node.moving ? [] : [node.x, node.y])])
    let entry = this.entries.get(key)
    if (!entry) {
      const initialState = stateKeys.map(key => [key, Reflect.get(ctx, key, ctx)] as const)
      const initialDash = ctx.getLineDash()
      const commands = record(ctx, draw)
      entry = {
        x: node.x, y: node.y, commands,
        movingCommands: prune(commands, commands.map(() => true)),
        image: undefined, interior: undefined, interiorBoxes: [], pixels: 0,
        variantKey: undefined, variant: [],
      }
      if (!node.moving && node.opaque && matrix.b === 0 && matrix.c === 0 && matrix.a > 0 && matrix.d > 0) {
        const a = matrix.a, d = matrix.d
        const inset = node.cornerRadius + 2 / a
        const left = Math.ceil((node.x + inset) * a + matrix.e)
        const top = Math.ceil((node.y + inset) * d + matrix.f)
        const right = Math.floor((node.x + node.width - inset) * a + matrix.e)
        const bottom = Math.floor((node.y + node.height - inset) * d + matrix.f)
        const x1 = Math.ceil((node.x + 2 / a) * a + matrix.e)
        const y1 = Math.ceil((node.y + 2 / d) * d + matrix.f)
        const x2 = Math.floor((node.x + node.width - 2 / a) * a + matrix.e)
        const y2 = Math.floor((node.y + node.height - 2 / d) * d + matrix.f)
        if (left < right && top < bottom && x1 <= left && right <= x2 && y1 <= top && bottom <= y2 &&
          x1 < ctx.canvas.width && x2 > 0 && y1 < ctx.canvas.height && y2 > 0) {
          this.reserve(pixels)
          const surface = new OffscreenCanvas(ctx.canvas.width, ctx.canvas.height)
          const target = surface.getContext('2d')!
          for (const [key, value] of initialState) Reflect.set(target, key, value, target)
          target.setLineDash(initialDash)
          target.setTransform(matrix)
          replay(target, commands)
          entry.image = surface
          entry.pixels = pixels
          const interior = new Path2D()
          interior.moveTo(left, y1); interior.lineTo(right, y1); interior.lineTo(right, top); interior.lineTo(x2, top)
          interior.lineTo(x2, bottom); interior.lineTo(right, bottom); interior.lineTo(right, y2); interior.lineTo(left, y2)
          interior.lineTo(left, bottom); interior.lineTo(x1, bottom); interior.lineTo(x1, top); interior.lineTo(left, top); interior.closePath()
          entry.interior = interior
          entry.interiorBoxes = [
            { minX: left, minY: y1, maxX: right, maxY: y2 },
            { minX: x1, minY: top, maxX: x2, maxY: bottom },
          ]
        }
      }
      this.reserve(entry.pixels)
      this.entries.set(key, entry)
      this.pixels += entry.pixels
      return
    }
    let commands = entry.movingCommands
    if (!node.moving) {
      const interiorBoxes = entry.interiorBoxes
      const selected = entry.commands.map(command => {
        if ('setter' in command || !command.bounds) return true
        const bounds = command.bounds
        return !interiorBoxes.some(box => contains(box, bounds)) && damage.some(box => intersects(box, bounds))
      })
      const variantKey = selected.map(value => value ? '1' : '0').join('')
      if (variantKey !== entry.variantKey) {
        entry.variant = prune(entry.commands, selected)
        entry.variantKey = variantKey
      }
      commands = entry.variant
    }
    const dx = node.moving ? node.x - entry.x : 0
    const dy = node.moving ? node.y - entry.y : 0
    if (dx || dy) ctx.translate(dx, dy)
    replay(ctx, commands)
    if (dx || dy) ctx.setTransform(matrix)
    if (entry.image && entry.interior) {
      ctx.save()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clip(entry.interior)
      ctx.globalAlpha = 1
      ctx.drawImage(entry.image, 0, 0)
      ctx.restore()
    }
  }
}
