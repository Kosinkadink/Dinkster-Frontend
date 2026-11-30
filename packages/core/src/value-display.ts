import type { Json } from './format/document.js'

/** Read-only text only; callers keep the original value for editing, copying and storage. */
export function formatReadOnlyValue(value: Json | bigint): string {
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value)
    if (Number.isInteger(value)) return BigInt(value).toString()
    const rounded = value.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 4 })
    if (Number(rounded) !== 0) return rounded
    // Significant zeroes between the first two non-zero digits still occupy places.
    const [mantissa, exponent] = Math.abs(value).toExponential().split('e')
    const digits = mantissa!.replace('.', '')
    let nonzero = 0
    let precision = 0
    for (const digit of digits) {
      precision++
      if (digit !== '0' && ++nonzero === 2) break
    }
    return `${value < 0 ? '-' : ''}0.${'0'.repeat(-Number(exponent) - 1)}${digits.slice(0, precision)}`
  }
  if (typeof value === 'string') return value
  if (Array.isArray(value) && value.every((item) => item === null || typeof item !== 'object')) {
    return value.map((item) => formatReadOnlyValue(item)).join('\n')
  }
  return JSON.stringify(value)
}
