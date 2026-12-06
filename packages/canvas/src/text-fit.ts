/**
 * Shared text measurement + fit-to-width for canvas painters.
 *
 * measureText is the hottest call in widget painting: every visible row used
 * to measure its label and value with a strip-one-character loop per repaint.
 * This module memoizes exact measureText results per context+font and finds
 * truncation points by binary search over prefix length (O(log n) measures,
 * each cached), so steady-state repaints answer entirely from the cache.
 * The prepare-once/answer-cheap idea follows pretext; full glyph-run
 * preparation remains unnecessary because measured multiline wrapping uses
 * the same memoized widths and binary-searches each visual line.
 *
 * Caches key on the ctx OBJECT (WeakMap) plus ctx.font, so two canvases (or
 * two tests stubbing measureText differently) never poison each other, and a
 * dropped canvas releases its cache. Call resetTextMetrics(ctx) if font
 * metrics change under a fixed font string (e.g. a webfont finishing load).
 */

import { canvasPaintTokens } from './tokens.js'

const MAX_ENTRIES = 8192
const ELLIPSIS = '...'

/** Compact multiline rhythm shared by canvas previews and the DOM editor. */
export function multilineLineHeight(fontSize: number): number {
  return Math.ceil(fontSize * canvasPaintTokens.type.multilineLeadingNumerator / canvasPaintTokens.type.multilineLeadingDenominator)
}

/** Center Noto Sans capitals without moving the row's marks or geometry. */
export function paintCenteredText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  centerY: number,
  fontSize: number,
  maxWidth?: number,
): void {
  const previous = ctx.textBaseline
  ctx.textBaseline = 'alphabetic'
  const baseline = centerY + fontSize * canvasPaintTokens.type.capHeight / 2
  if (maxWidth === undefined) ctx.fillText(text, x, baseline)
  else ctx.fillText(text, x, baseline, maxWidth)
  ctx.textBaseline = previous
}

interface FontCache {
  readonly widths: Map<string, number>
  readonly fits: Map<string, string>
  readonly wraps: Map<string, string[]>
}

const caches = new WeakMap<CanvasRenderingContext2D, FontCache>()

function cacheFor(ctx: CanvasRenderingContext2D): FontCache {
  let c = caches.get(ctx)
  if (!c) caches.set(ctx, (c = { widths: new Map(), fits: new Map(), wraps: new Map() }))
  return c
}

/** Drop cached metrics for one context (webfont load changed real metrics). */
export function resetTextMetrics(ctx: CanvasRenderingContext2D): void {
  caches.delete(ctx)
}

/** FIFO-ish eviction: Map iteration order is insertion order; visible rows
 * re-insert every frame, so the oldest quarter is the least likely needed. */
function evict(map: Map<string, unknown>, limit = MAX_ENTRIES): void {
  if (map.size < limit) return
  let drop = limit >> 2
  for (const key of map.keys()) {
    map.delete(key)
    if (--drop <= 0) break
  }
}

/** Memoized ctx.measureText(text).width for the context's CURRENT (or supplied) font. */
export function measureWidth(ctx: CanvasRenderingContext2D, text: string, font?: string): number {
  const cache = cacheFor(ctx).widths
  const activeFont = font ?? ctx.font
  const key = `${activeFont}\u0000${text}`
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  const previous = font !== undefined && ctx.font !== font ? ctx.font : undefined
  if (previous !== undefined) ctx.font = font!
  const w = ctx.measureText(text).width
  if (previous !== undefined) ctx.font = previous
  evict(cache)
  cache.set(key, w)
  return w
}

/**
 * Truncate a single-line run to fit maxWidth, appending '...' when shortened.
 * Exact (verifies with real measurements), found via binary search on prefix
 * length. Width quantizes down to whole pixels so cache keys stay hot across
 * subpixel layout jitter without ever overflowing the requested width.
 */
export function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  const w = Math.floor(maxWidth)
  // NaN survives Math.floor and every <= comparison: a non-finite width is
  // unusable and must not seed the fit cache under a NaN key.
  if (!Number.isFinite(w) || w <= 0) return ''
  const cache = cacheFor(ctx).fits
  const key = `${ctx.font}\u0000${w}\u0000${text}`
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  const out = computeFit(ctx, text, w)
  evict(cache)
  cache.set(key, out)
  return out
}

function computeFit(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (measureWidth(ctx, text) <= width) return text
  if (measureWidth(ctx, ELLIPSIS) > width) return ''
  // Longest prefix whose width plus the ellipsis fits. Assumes width is
  // non-decreasing in prefix length (true for any practical run).
  let lo = 0 // known to fit (bare ellipsis checked above)
  let hi = text.length - 1 // full text already failed
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (measureWidth(ctx, `${text.slice(0, mid)}${ELLIPSIS}`) <= width) lo = mid
    else hi = mid - 1
  }
  return `${text.slice(0, lo).trimEnd()}${ELLIPSIS}`
}

/**
 * Share the stem's room between its beginning and end, keeping the extension
 * whole. A name too long for that is cut at its end instead, and is left out
 * only when not even its first letter fits before the ellipsis.
 */
export function fitFileName(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  const width = Math.floor(maxWidth)
  if (!Number.isFinite(width) || width <= 0) return ''
  const cache = cacheFor(ctx).fits
  const key = `file\u0000${ctx.font}\u0000${width}\u0000${text}`
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  let fitted = text
  if (measureWidth(ctx, text) > width) {
    const characters = Array.from(text)
    const dot = characters.lastIndexOf('.')
    const extension = dot > 0 ? characters.length - dot : 0
    const candidate = (kept: number): string => {
      const tail = extension + Math.floor((kept - extension) / 2)
      return characters.slice(0, kept - tail).join('').trimEnd() + ELLIPSIS + characters.slice(-tail).join('')
    }
    let low = extension + 2
    let high = characters.length - 1
    fitted = ''
    if (low <= high && measureWidth(ctx, candidate(low)) <= width) {
      while (low < high) {
        const middle = Math.ceil((low + high) / 2)
        if (measureWidth(ctx, candidate(middle)) <= width) low = middle
        else high = middle - 1
      }
      fitted = candidate(low)
    } else {
      const cut = fitText(ctx, text, width)
      fitted = cut === ELLIPSIS ? '' : cut
    }
  }
  evict(cache)
  cache.set(key, fitted)
  return fitted
}

/**
 * Wrap one canonical line into measured visual lines. Word boundaries are
 * preferred, while a single overlong token breaks at the widest fitting
 * character so canvas text can never create horizontal overflow. A bounded
 * preview requests only the lines it can show (plus one to detect overflow).
 */
export function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines = Infinity): string[] {
  const width = Math.floor(maxWidth)
  if (maxLines <= 0) return []
  if (text === '') return ['']
  if (!Number.isFinite(width) || width <= 0) return ['']
  const cache = cacheFor(ctx).wraps
  const key = `${ctx.font}\u0000${width}\u0000${maxLines}\u0000${text}`
  const hit = cache.get(key)
  if (hit !== undefined) return [...hit]
  const lines = computeWrap(ctx, text, width, maxLines)
  evict(cache, 256)
  cache.set(key, lines)
  return [...lines]
}

function computeWrap(ctx: CanvasRenderingContext2D, text: string, width: number, maxLines: number): string[] {
  const lines: string[] = []
  let start = 0
  while (start < text.length && lines.length < maxLines) {
    // Bracket the fitting prefix locally, without measuring or copying the
    // unseen remainder. Offsets preserve supplementary code points.
    const offsets = [start]
    let lo = 0
    let hi = 1
    while (true) {
      while (offsets.length <= hi && offsets.at(-1)! < text.length) {
        const offset = offsets.at(-1)!
        offsets.push(offset + (text.codePointAt(offset)! > 0xffff ? 2 : 1))
      }
      hi = offsets.length - 1
      if (measureWidth(ctx, text.slice(start, offsets[hi])) > width) break
      if (offsets[hi] === text.length) {
        lines.push(text.slice(start))
        return lines
      }
      lo = hi
      hi *= 2
    }
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (measureWidth(ctx, text.slice(start, offsets[mid])) <= width) lo = mid
      else hi = mid - 1
    }
    const fit = Math.max(1, lo)
    let whitespace = -1
    for (let index = 0; index <= fit; index += 1) {
      const character = text[offsets[index]!]
      if (character === ' ' || character === '\t') whitespace = index
    }
    const end = whitespace > 0 ? whitespace : fit
    lines.push(text.slice(start, offsets[end]))
    start = offsets[end]! + (whitespace > 0 ? 1 : 0)
    while (text[start] === ' ' || text[start] === '\t') start += 1
  }
  return lines
}

/** A shortened field name keeps three non-space characters before its dots. */
export function rowLabelFloor(ctx: CanvasRenderingContext2D, label: string): number {
  const letters = Array.from(label)
  let count = 0
  let end = 0
  while (end < letters.length && count < 3) {
    if (/\S/u.test(letters[end]!)) count++
    end++
  }
  return Math.ceil(measureWidth(ctx, end < letters.length ? letters.slice(0, end).join('') + ELLIPSIS : label))
}

/** Do not cut a short name for a value that still cannot fit whole. */
export function rowValueWidth(ctx: CanvasRenderingContext2D, label: string, value: string, available: number,
  nameWidth = Math.ceil(measureWidth(ctx, label)), nameFloor = rowLabelFloor(ctx, label)): number {
  const width = Math.max(0, available - nameFloor)
  const besideName = Math.max(0, available - nameWidth)
  return /^[\p{L}\p{N} ]{1,6}$/u.test(label) && measureWidth(ctx, value) > Math.floor(width)
    && besideName >= rowLabelFloor(ctx, value) ? besideName : width
}
