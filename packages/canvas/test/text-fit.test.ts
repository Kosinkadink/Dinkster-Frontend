/**
 * Text fit utilities: memoized measurement and binary-search truncation.
 * The measure cache keys on the ctx
 * OBJECT plus font, so contexts with different metrics never cross-poison.
 */
import { describe, expect, it } from 'vitest'
import { fitText, measureWidth, resetTextMetrics, wrapText } from '../src/text-fit.js'

function countingCtx(pxPerChar = 6): { ctx: CanvasRenderingContext2D; calls: () => number } {
  let calls = 0
  const ctx = {
    font: '12px system-ui',
    measureText: (t: string) => {
      calls += 1
      return { width: t.length * pxPerChar }
    },
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls: () => calls }
}

describe('measureWidth', () => {

  it('two contexts with different metrics never share entries', () => {
    const a = countingCtx(6)
    const b = countingCtx(10)
    expect(measureWidth(a.ctx, 'abc')).toBe(18)
    expect(measureWidth(b.ctx, 'abc')).toBe(30)
  })

})

describe('fitText', () => {

  it('truncates with an ASCII ellipsis to exactly the widest fitting prefix', () => {
    const { ctx } = countingCtx()
    // 6px/char: 'abcdefghij' = 60px. At 42px, prefix+'...' must be <= 7 chars.
    expect(fitText(ctx, 'abcdefghij', 42)).toBe('abcd...')
    expect(fitText(ctx, 'alpha beta gamma', 54)).toBe('alpha...')
    expect(fitText(ctx, 'alpha  ', 54)).toBe('alpha  ')
  })

  it('matches the naive strip-one-character loop on every width', () => {
    const { ctx } = countingCtx()
    const text = 'the quick brown fox jumps'
    const naive = (t: string, w: number): string => {
      if (w <= 0) return ''
      if (t.length * 6 <= w) return t
      if (18 > w) return ''
      let end = t.length
      while (end > 0 && (end + 3) * 6 > w) end -= 1
      return `${t.slice(0, end).trimEnd()}...`
    }
    for (let w = 0; w <= text.length * 6 + 6; w += 1) {
      expect(fitText(ctx, text, w)).toBe(naive(text, w))
    }
  })

})

describe('wrapText', () => {
  it('bounds long preview layout and reuses unchanged wraps', () => {
    let pixels = 6
    let measuredCharacters = 0
    const ctx = {
      font: '12px test',
      measureText: (text: string) => {
        measuredCharacters += text.length
        return { width: Array.from(text).length * pixels }
      },
    } as unknown as CanvasRenderingContext2D
    const text = `alpha  beta\t\u{1f600}gamma ${'xyz'.repeat(100_000)}`
    expect(wrapText(ctx, text, 36, 3)).toEqual(['alpha ', 'beta', '\u{1f600}gamma'])
    // Each of three rows measures its remainder and a geometrically
    // shrinking prefix search, rather than wrapping the entire output.
    expect(measuredCharacters).toBeLessThan(text.length * 7)
    const measured = measuredCharacters
    const first = wrapText(ctx, text, 36, 3)
    first[0] = 'changed by caller'
    expect(wrapText(ctx, text, 36, 3)).toEqual(['alpha ', 'beta', '\u{1f600}gamma'])
    expect(measuredCharacters).toBe(measured)
    expect(wrapText(ctx, text, 30, 3)).toEqual(['alpha', 'beta', '\u{1f600}gamm'])
    pixels = 12
    ctx.font = '24px test'
    expect(wrapText(ctx, text, 36, 3)).toEqual(['alp', 'ha ', 'bet'])
    pixels = 6
    resetTextMetrics(ctx)
    expect(wrapText(ctx, text, 36, 3)).toEqual(['alpha ', 'beta', '\u{1f600}gamma'])
  })

  it('wraps at word boundaries without ellipsizing', () => {
    const { ctx } = countingCtx()
    expect(wrapText(ctx, 'alpha beta gamma', 60)).toEqual(['alpha beta', 'gamma'])
  })

  it('breaks an overlong token at measured character boundaries', () => {
    const { ctx } = countingCtx()
    expect(wrapText(ctx, 'abcdefghij', 24)).toEqual(['abcd', 'efgh', 'ij'])
  })

  it('preserves an empty canonical line', () => {
    const { ctx } = countingCtx()
    expect(wrapText(ctx, '', 60)).toEqual([''])
  })

  it('does not carry boundary whitespace onto the next visual line', () => {
    const { ctx } = countingCtx()
    expect(wrapText(ctx, 'alpha beta', 30)).toEqual(['alpha', 'beta'])
    expect(wrapText(ctx, 'alpha   beta', 30)).toEqual(['alpha', 'beta'])
    expect(wrapText(ctx, '  alpha', 42)).toEqual(['  alpha'])
  })

  it('consumes trailing spaces across the width boundary without a phantom row', () => {
    const { ctx } = countingCtx()
    expect(wrapText(ctx, `alpha${' '.repeat(12)}`, 30)).toEqual(['alpha'])
  })

  it('never splits a supplementary code point', () => {
    const { ctx } = countingCtx()
    const emoji = '\u{1f600}'
    expect(wrapText(ctx, emoji.repeat(3), 24)).toEqual([emoji.repeat(2), emoji])
  })
})
