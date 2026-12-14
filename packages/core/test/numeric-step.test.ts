/**
 * Shared INT/FLOAT stepping semantics: the canvas edge-zone stepper and
 * queue-time controller advancement both derive from these helpers, so this
 * suite pins the single source - step defaults by widget kind, decimal
 * quantization, the allowed-value walk (offset, limits, special values), and
 * the randomize grids.
 */
import { describe, expect, it } from 'vitest'
import { correctNumericValue, dragNumericValue, formatWidgetDisplayValue, formatWidgetValue, numericStepConstraints, randomNumericValue, stepNumericValue } from '../src/index.js'

describe('numericStepConstraints', () => {

  it('falls back on a nonpositive or non-finite declared step', () => {
    expect(numericStepConstraints({ widgetType: 'INT', options: { step: 0 } }).step).toBe(1n)
    expect(numericStepConstraints({ widgetType: 'FLOAT', options: { step: -0.5 } }).step).toBe(0.1)
    expect(numericStepConstraints({ widgetType: 'FLOAT', options: { step: Number.NaN } }).step).toBe(0.1)
  })

})

describe('correctNumericValue', () => {
  it('corrects stored numbers on the allowed grid, with lower ties and unchanged specials and decimals', () => {
    const int = (options: Record<string, unknown>) => numericStepConstraints({ widgetType: 'INT', options })
    const float = (options: Record<string, unknown>) => numericStepConstraints({ widgetType: 'FLOAT', options })
    expect(correctNumericValue(14, int({ min: 0, max: 20, step: 4 }))).toBe(12)
    expect(correctNumericValue(14.01, int({ min: 0, max: 20, step: 4 }))).toBe(16)
    expect(correctNumericValue(-6, int({ offset: 1, step: 4 }))).toBe(-7)
    expect(correctNumericValue(99, int({ min: 10, max: 20, offset: 1, step: 4 }))).toBe(17)
    expect(correctNumericValue(-99, int({ min: 10, max: 20, offset: 1, step: 4 }))).toBe(13)
    expect(correctNumericValue(2, int({ min: 2, max: 3, offset: 0, step: 4 }))).toBeUndefined()
    expect(correctNumericValue(0, int({ min: 2, max: 3, offset: 0, step: 4, special: [{ value: 0, label: 'off' }] }))).toBe(0)
    expect(correctNumericValue('9007199254740998', int({ min: '9007199254740993', max: '9007199254741003', step: 4 }))).toBe('9007199254740997')
    expect(correctNumericValue(6, int({ min: 0, max: 20, step: 4, offsetUnknown: true }))).toBe(6)
    expect(correctNumericValue(21, int({ min: 0, max: 20, step: 4, offsetUnknown: true }))).toBe(20)
    expect(correctNumericValue(7.53, float({ min: 0, max: 10, step: 0.1 }))).toBe(7.53)
    expect(correctNumericValue(12.5, float({ min: 0, max: 10, step: 0.1 }))).toBe(10)
    expect(correctNumericValue(-1, float({ min: 0, max: 10, special: [{ value: -1, label: 'off' }] }))).toBe(-1)
  })
})

describe('stepNumericValue', () => {
  const float = numericStepConstraints({ widgetType: 'FLOAT', options: {} })

  it('quantizes decimal steps (no binary float noise)', () => {
    expect(stepNumericValue(0.2, 1, float)).toBe(0.3)
    expect(stepNumericValue(0.3, -1, float)).toBe(0.2)
    const temperature = numericStepConstraints({ widgetType: 'FLOAT', options: { step: 0.05 } })
    expect(stepNumericValue(0.405, 1, temperature)).toBe(0.455)
    expect(stepNumericValue(-0.405, -1, temperature)).toBe(-0.455)
    expect(dragNumericValue(0.405, 4, temperature)).toBe(0.455)
    expect(stepNumericValue(0.12345678901234, 1, temperature)).toBe(0.17345678901234)
  })

  it('clamps to min/max after stepping', () => {
    const bounded = numericStepConstraints({ widgetType: 'FLOAT', options: { min: 0.1, max: 0.9, step: 0.1 } })
    expect(stepNumericValue(0.9, 1, bounded)).toBe(0.9)
    expect(stepNumericValue(0.1, -1, bounded)).toBe(0.1)
    expect(stepNumericValue(0.85, 1, bounded)).toBe(0.9)
  })

  it('steps integers to the next allowed value: min plus a multiple of step, inside the limits', () => {
    const int = numericStepConstraints({ widgetType: 'INT', options: { min: 10, max: 20, step: 3 } })
    expect(stepNumericValue(13, 1, int)).toBe(16)
    expect(stepNumericValue(11, 1, int)).toBe(13)
    expect(stepNumericValue(11, -1, int)).toBe(10)
    // 20 is not on the step, so up from 19 has nowhere to go.
    expect(stepNumericValue(19, 1, int)).toBe(19)
    expect(stepNumericValue(20, -1, int)).toBe(19)
  })

  it('counts the step from offset and visits special values outside the limits', () => {
    const plain = numericStepConstraints({ widgetType: 'INT', options: { min: 0, step: 8 } })
    expect(stepNumericValue(13, 1, plain)).toBe(16)
    expect(stepNumericValue(13, -1, plain)).toBe(8)
    const offset = numericStepConstraints({ widgetType: 'INT', options: { step: 4, offset: 1 } })
    expect(stepNumericValue(-7, 1, offset)).toBe(-3)
    expect(stepNumericValue(-6, -1, offset)).toBe(-7)
    const frames = numericStepConstraints({ widgetType: 'INT', options: { min: 1, step: 4, special: [{ value: 0, label: 'off' }] } })
    expect(stepNumericValue(0, 1, frames)).toBe(1)
    expect(stepNumericValue(1, -1, frames)).toBe(0)
    expect(stepNumericValue(0, -1, frames)).toBe(0)
    // While a worked-out offset is not known there is no grid: a step moves from the value, never onto min's grid.
    const unknown = numericStepConstraints({ widgetType: 'INT', options: { min: 0, max: 20, step: 4, offsetUnknown: true } })
    expect(stepNumericValue(6, 1, unknown)).toBe(10)
    expect(stepNumericValue(6, -1, unknown)).toBe(2)
    expect(stepNumericValue(18, 1, unknown)).toBe(18)
  })

  it('shows a special value by its label, and a drag that has not moved a step leaves it', () => {
    const frames = { widgetType: 'INT', options: { min: 1, step: 4, special: [{ value: 0, label: 'off' }, { value: '18446744073709551615', label: 'all' }] } }
    expect(formatWidgetValue(0, frames)).toBe('off')
    expect(formatWidgetValue('18446744073709551615', frames)).toBe('all')
    expect(formatWidgetValue(5, frames)).toBe('5')
    const scale = { widgetType: 'FLOAT', options: { min: 0.5, max: 1, step: 0.1, special: [{ value: 0, label: 'off' }] } }
    expect(formatWidgetValue(0, scale)).toBe('off')
    expect(formatWidgetValue(0.5, scale)).toBe('0.5')
    expect(formatWidgetValue(640, { widgetType: 'FLOAT', options: { precision: 0 } })).toBe('640')
    expect(formatWidgetValue(-10.5, { widgetType: 'FLOAT', options: { precision: 0 } })).toBe('-10')
    expect(formatWidgetValue(50, { widgetType: 'FLOAT', options: { precision: 1 } })).toBe('50.0')
    expect(formatWidgetValue(0.35000000000000003, scale)).toBe('0.35')
    expect(formatWidgetValue(0.123456789, { widgetType: 'FLOAT', options: { precision: 9 } })).toBe('0.123456789')
    expect(formatWidgetValue(0.123456789, scale)).toBe('0.123457')
    const percent = { widgetType: 'FLOAT', options: { step: 0.1, unit: '%' } }
    expect(formatWidgetDisplayValue(12.5, percent)).toBe('12.5%')
    expect(formatWidgetValue(12.5, percent)).toBe('12.5')
    expect(stepNumericValue(12.5, 1, numericStepConstraints(percent))).toBe(12.6)
    expect(formatWidgetDisplayValue(-3, { widgetType: 'INT', options: { unit: 'ms', unitSpace: true } })).toBe('-3 ms')
    expect(formatWidgetDisplayValue(0, { ...scale, options: { ...scale.options, unit: '%' } })).toBe('off')
    expect(dragNumericValue(0, 3, numericStepConstraints(frames))).toBe(0)
    expect(dragNumericValue(0, 40, numericStepConstraints(frames))).toBe(40)
  })

  it('steps a decimal past a limit to the nearest special value beyond it', () => {
    const scale = numericStepConstraints({ widgetType: 'FLOAT', options: { min: 0.5, max: 1, step: 0.1, special: [{ value: 0, label: 'off' }, { value: 2, label: 'auto' }] } })
    expect(stepNumericValue(0.5, -1, scale)).toBe(0)
    expect(stepNumericValue(0.95, 1, scale)).toBe(2)
    expect(stepNumericValue(0.7, 1, scale)).toBe(0.8)
  })

  it('steps unbounded INT values across the JS safe-integer boundary', () => {
    const int = numericStepConstraints({ widgetType: 'INT', options: {} })
    expect(stepNumericValue(Number.MAX_SAFE_INTEGER, 1, int)).toBe('9007199254740992')
    expect(stepNumericValue(Number.MIN_SAFE_INTEGER, -1, int)).toBe('-9007199254740992')
    expect(stepNumericValue('18446744073709551614', 1, int)).toBe('18446744073709551615')
    expect(stepNumericValue('18446744073709551615', 1, int)).toBe('18446744073709551615')
  })

  it('normalizes a fractional legacy INT value before stepping', () => {
    const int = numericStepConstraints({ widgetType: 'INT', options: { step: 3 } })
    expect(stepNumericValue(10.6, 1, int)).toBe(12)
    expect(Number.isSafeInteger(stepNumericValue(10.6, 1, int))).toBe(true)
  })

  it('steps and clamps unsafe decimal integers exactly', () => {
    const int = numericStepConstraints({ widgetType: 'INT', options: {
      min: 0,
      max: '18446744073709551615',
      step: 1,
    } })
    expect(stepNumericValue(Number.MAX_SAFE_INTEGER, 1, int)).toBe('9007199254740992')
    expect(stepNumericValue('18446744073709551614', 1, int)).toBe('18446744073709551615')
    expect(stepNumericValue('18446744073709551615', 1, int)).toBe('18446744073709551615')
    expect(stepNumericValue('9007199254740992', -1, int)).toBe(Number.MAX_SAFE_INTEGER)
  })
})

describe('randomNumericValue', () => {
  it('samples integers uniformly in [ceil(min), floor(max)], step ignored (seed semantics)', () => {
    const int = numericStepConstraints({ widgetType: 'INT', options: { min: 10, max: 20, step: 3 } })
    expect(randomNumericValue(int, () => 0.5)).toBe(15)
    expect(randomNumericValue(int, () => 0)).toBe(10)
    expect(randomNumericValue(int, () => 0.999999)).toBe(20)
  })

  it('defaults integer bounds to 0 / MAX_SAFE_INTEGER', () => {
    const int = numericStepConstraints({ widgetType: 'INT', options: {} })
    expect(randomNumericValue(int, () => 0)).toBe(0)
    expect(randomNumericValue(int, () => 0.999999999)).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER)
    expect(Number.isSafeInteger(randomNumericValue(int, () => 0.5))).toBe(true)
  })

  it('keeps a legacy 2^64-style integer maximum inside the JS-safe range', () => {
    const int = numericStepConstraints({ widgetType: 'INT', options: {
      min: 0,
      max: 18_446_744_073_709_551_615,
    } })
    const value = randomNumericValue(int, () => 0.999999999)
    expect(typeof value).toBe('number')
    expect(value as number).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER)
    expect(Number.isSafeInteger(value)).toBe(true)
  })

  it('keeps an unsafe-high legacy minimum randomizable as a safe integer', () => {
    const int = numericStepConstraints({ widgetType: 'INT', options: {
      min: Number.MAX_SAFE_INTEGER + 100,
    } })
    expect(randomNumericValue(int, () => 0.5)).toBe(Number.MAX_SAFE_INTEGER)
  })

  it('randomizes across the full uint64 range without losing precision', () => {
    const int = numericStepConstraints({ widgetType: 'INT', options: {
      min: 0,
      max: '18446744073709551615',
    } })
    expect(randomNumericValue(int, () => 0)).toBe(0)
    expect(randomNumericValue(int, () => 0.9999999999999999)).toBe('18446744073709551615')
    const midpoint = randomNumericValue(int, () => 0.5)
    expect(typeof midpoint).toBe('string')
    expect(BigInt(midpoint)).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER))
  })

  it('samples floats on the step grid inside [min, max]', () => {
    const float = numericStepConstraints({ widgetType: 'FLOAT', options: { min: 0.1, max: 0.9, step: 0.1 } })
    expect(randomNumericValue(float, () => 0.5)).toBe(0.5)
    expect(randomNumericValue(float, () => 0)).toBe(0.1)
    expect(randomNumericValue(float, () => 0.999999)).toBe(0.9)
    // Every grid point is a clean decimal and in bounds.
    for (let index = 0; index < 9; index++) {
      const value = randomNumericValue(float, () => index / 9)
      expect(value as number).toBeGreaterThanOrEqual(0.1)
      expect(value as number).toBeLessThanOrEqual(0.9)
      expect(Number.isFinite(value)).toBe(true)
      expect(value).toBe(Math.round((value as number) * 10) / 10)
    }
  })

  it('defaults float bounds to [min, min+1] / [0, 1] when absent', () => {
    const unbounded = numericStepConstraints({ widgetType: 'FLOAT', options: {} })
    expect(randomNumericValue(unbounded, () => 0)).toBe(0)
    expect(randomNumericValue(unbounded, () => 0.999999)).toBe(1)
    const minOnly = numericStepConstraints({ widgetType: 'FLOAT', options: { min: 2 } })
    expect(randomNumericValue(minOnly, () => 0)).toBe(2)
    expect(randomNumericValue(minOnly, () => 0.999999)).toBe(3)
  })

  it('excludes a partial final grid interval: the top draw lands on the last grid point', () => {
    // 0.0..0.25 with step 0.1: grid 0, 0.1, 0.2 (0.3 would exceed max).
    const float = numericStepConstraints({ widgetType: 'FLOAT', options: { min: 0, max: 0.25, step: 0.1 } })
    expect(randomNumericValue(float, () => 0.999999)).toBe(0.2)
  })

  it('never returns an off-grid value for a max sitting just below a grid point', () => {
    // (max - min) / step quantizes UP to 3 here, but 0.3 > max: the last
    // valid grid point is 0.2 - clamping to this max would be off-grid.
    const float = numericStepConstraints({ widgetType: 'FLOAT', options: { min: 0, max: 0.29999999999996, step: 0.1 } })
    expect(randomNumericValue(float, () => 0.999999)).toBe(0.2)
  })
})

describe('dragNumericValue', () => {
  const cfg = numericStepConstraints({ widgetType: 'FLOAT', options: { min: 0, max: 100, step: 0.01 } })

  it('moves one step per 4 px near the press, then faster with distance, and back to the start value', () => {
    expect(dragNumericValue(7, 40, cfg)).toBe(7.1)
    expect(dragNumericValue(7, -40, cfg)).toBe(6.9)
    expect(dragNumericValue(7, 3, cfg)).toBe(7)
    // 25 + ((200 - 100) / 4)^2 = 650 steps at 200 px; 2,525 at 300 px.
    expect(dragNumericValue(7, 200, cfg)).toBe(13.5)
    expect(dragNumericValue(7, 300, cfg)).toBe(32.25)
    expect(dragNumericValue(7, 0, cfg)).toBe(7)
  })

  it('is ten times faster with Shift and stays inside the limits', () => {
    expect(dragNumericValue(7, 40, cfg, true)).toBe(8)
    expect(dragNumericValue(7, 400, cfg)).toBe(63.5)
    expect(dragNumericValue(7, 2000, cfg)).toBe(100)
    expect(dragNumericValue(7, -2000, cfg)).toBe(0)
  })

  it('keeps 64-bit whole numbers exact', () => {
    const seed = numericStepConstraints({ widgetType: 'INT', options: { min: 0, max: '18446744073709551615' } })
    expect(dragNumericValue('18446744073709551600', 40, seed)).toBe('18446744073709551610')
    expect(dragNumericValue('18446744073709551600', 400, seed)).toBe('18446744073709551615')
  })
})
