/** Shared numeric stepping keeps canvas controls and queue-time advancement identical. */
import { formatReadOnlyValue } from '../value-display.js'
import { comboOptionLabel, isComboValue } from './combo-options.js'
import { isNumberWidget, type WidgetSpec } from './model.js'
import { widgetValueOf } from './widget-value.js'

const MAX_SAFE_INTEGER = BigInt(Number.MAX_SAFE_INTEGER)
const MIN_SAFE_INTEGER = BigInt(Number.MIN_SAFE_INTEGER)
export const MIN_INTEGER_WIDGET_VALUE = -(2n ** 63n)
export const MAX_INTEGER_WIDGET_VALUE = 2n ** 64n - 1n
const CANONICAL_DECIMAL_INTEGER = /^-?(?:0|[1-9][0-9]*)$/

export type IntegerWidgetValue = number | string

/** Set by the editor on a number widget's options while its worked-out offset is not known. */
export const OFFSET_UNKNOWN = 'offsetUnknown'

export interface IntegerStepConstraints {
  readonly integer: true
  readonly step: bigint
  readonly min?: bigint
  readonly max?: bigint
  /**
   * What the step counts from: the declared offset, else min, else 0.
   * Undefined while a worked-out offset is not known: there is no step grid,
   * so a step moves from the current value.
   */
  readonly offset?: bigint
  /** Values allowed outside the limits and off the step, ascending. */
  readonly special: readonly bigint[]
}

export interface FloatStepConstraints {
  readonly integer: false
  readonly step: number
  readonly min: number
  readonly max: number
  /** Values allowed outside the limits, ascending. */
  readonly special: readonly number[]
}

export type NumericStepConstraints = IntegerStepConstraints | FloatStepConstraints

export function isCanonicalUnsafeInteger(value: unknown): value is string {
  if (typeof value !== 'string' || !CANONICAL_DECIMAL_INTEGER.test(value)) return false
  try {
    const parsed = BigInt(value)
    return parsed >= MIN_INTEGER_WIDGET_VALUE && parsed <= MAX_INTEGER_WIDGET_VALUE
      && (parsed < MIN_SAFE_INTEGER || parsed > MAX_SAFE_INTEGER)
  } catch {
    return false
  }
}

export function isIntegerWidgetValue(value: unknown): value is IntegerWidgetValue {
  return (typeof value === 'number' && Number.isFinite(value)
    && (!Number.isInteger(value) || Number.isSafeInteger(value)))
    || isCanonicalUnsafeInteger(value)
}

export function integerWidgetValue(value: bigint): IntegerWidgetValue {
  return value >= MIN_SAFE_INTEGER && value <= MAX_SAFE_INTEGER ? Number(value) : value.toString()
}

function finiteOption(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function integerOption(value: unknown): bigint | undefined {
  if (isCanonicalUnsafeInteger(value)) return BigInt(value)
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) return undefined
  if (value > Number.MAX_SAFE_INTEGER) return MAX_SAFE_INTEGER
  if (value < Number.MIN_SAFE_INTEGER) return MIN_SAFE_INTEGER
  return BigInt(value)
}

export function numericStepConstraints(widget: Pick<WidgetSpec, 'widgetType' | 'options'>): NumericStepConstraints {
  const integer = widgetValueOf(widget) === 'integer'
  if (integer) {
    let min = integerOption(widget.options['min'])
    let max = integerOption(widget.options['max'])
    const rawMin = widget.options['min']
    const rawMax = widget.options['max']
    const invertedLegacyRange = typeof rawMin === 'number' && typeof rawMax === 'number'
      && Number.isFinite(rawMin) && Number.isFinite(rawMax) && rawMin > rawMax
    if (invertedLegacyRange || (min !== undefined && max !== undefined && min > max)) {
      min = undefined
      max = undefined
    }
    const declaredStep = integerOption(widget.options['step'])
    return {
      integer: true,
      step: declaredStep !== undefined && declaredStep > 0n ? declaredStep : 1n,
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(widget.options[OFFSET_UNKNOWN] === true ? {} : { offset: integerOption(widget.options['offset']) ?? min ?? 0n }),
      special: specialValues(widget.options['special'], integerOption),
    }
  }

  const rawMin = finiteOption(widget.options['min'])
  const rawMax = finiteOption(widget.options['max'])
  const validRange = rawMin === undefined || rawMax === undefined || rawMin <= rawMax
  const declaredStep = finiteOption(widget.options['step'])
  return {
    integer: false,
    step: declaredStep !== undefined && declaredStep > 0 ? declaredStep : 0.1,
    min: validRange ? (rawMin ?? -Infinity) : -Infinity,
    max: validRange ? (rawMax ?? Infinity) : Infinity,
    special: specialValues(widget.options['special'], finiteOption),
  }
}

function exactInteger(value: unknown): bigint | undefined {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value)
  return isCanonicalUnsafeInteger(value) ? BigInt(value) : undefined
}

/**
 * The label of the declared special value equal to `value`, which a row shows
 * in place of the number. Only an exactly equal number counts.
 */
export function specialValueLabel(value: unknown, spec: Pick<WidgetSpec, 'widgetType' | 'options'>): string | undefined {
  // Only a number widget declares special values.
  const special = spec.options['special']
  if (!Array.isArray(special)) return undefined
  const read = numericStepConstraints(spec).integer ? exactInteger : finiteOption
  const current = read(value)
  if (current === undefined) return undefined
  for (const item of special) {
    if (typeof item !== 'object' || item === null) continue
    const { value: declared, label } = item as { value?: unknown; label?: unknown }
    if (typeof label === 'string' && read(declared) === current) return label
  }
  return undefined
}

function specialValues<T extends bigint | number>(raw: unknown, read: (value: unknown) => T | undefined): T[] {
  if (!Array.isArray(raw)) return []
  const values: T[] = []
  for (const item of raw) {
    const value = typeof item === 'object' && item !== null ? read((item as { value?: unknown }).value) : undefined
    if (value !== undefined) values.push(value)
  }
  return values.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

const floorDiv = (a: bigint, b: bigint): bigint => (a % b === 0n || a >= 0n ? a / b : a / b - 1n)

/**
 * The next allowed whole number past `current` in `direction`: offset plus a multiple of
 * step inside the limits, or a special value. Undefined when there is none.
 */
function nextIntegerValue(current: bigint, direction: -1 | 1, constraints: IntegerStepConstraints): bigint | undefined {
  const { step } = constraints
  const offset = constraints.offset ?? current
  const min = constraints.min ?? MIN_INTEGER_WIDGET_VALUE
  const max = constraints.max ?? MAX_INTEGER_WIDGET_VALUE
  let onStep: bigint | undefined
  if (direction === 1) {
    const from = current < min ? min - 1n : current
    const candidate = offset + (floorDiv(from - offset, step) + 1n) * step
    if (candidate <= max) onStep = candidate
  } else {
    const from = current > max ? max + 1n : current
    const candidate = offset + (-floorDiv(offset - from, step) - 1n) * step
    if (candidate >= min) onStep = candidate
  }
  const beyond = constraints.special.filter((value) => (direction === 1 ? value > current : value < current))
  const special = direction === 1 ? beyond[0] : beyond[beyond.length - 1]
  if (onStep === undefined) return special
  if (special === undefined) return onStep
  return direction === 1 ? (special < onStep ? special : onStep) : (special > onStep ? special : onStep)
}

/**
 * Correct a stored number to its limits and, for INT, the nearest step from
 * the declared offset. Ties use the lower value; declared specials stay.
 * Undefined means no valid correction can be determined, including when
 * no whole number fits both the step and the limits.
 * Callers must exclude values arriving by wire.
 */
export function correctNumericValue(
  current: IntegerWidgetValue,
  constraints: NumericStepConstraints,
  roundHalfUp = false,
): IntegerWidgetValue | undefined {
  if (!constraints.integer) {
    if (typeof current !== 'number' || !Number.isFinite(current)) return undefined
    if (constraints.special.includes(current)) return current
    return Math.min(constraints.max, Math.max(constraints.min, current))
  }
  if (!isIntegerWidgetValue(current)) return undefined
  const exact = exactInteger(current)
  if (exact !== undefined && constraints.special.includes(exact)) return current
  const min = constraints.min ?? MIN_INTEGER_WIDGET_VALUE
  const max = constraints.max ?? MAX_INTEGER_WIDGET_VALUE
  if (constraints.offset === undefined) {
    if (exact !== undefined) return integerWidgetValue(exact < min ? min : exact > max ? max : exact)
    return undefined
  }
  const { offset, step } = constraints
  const first = offset - floorDiv(offset - min, step) * step
  const last = offset + floorDiv(max - offset, step) * step
  if (first > last) return undefined
  const floor = exact ?? BigInt(Math.floor(current as number))
  const lower = offset + floorDiv(floor - offset, step) * step
  const upper = lower + step
  const lowerDistance = exact !== undefined ? exact - lower : (current as number) - Number(lower)
  const upperDistance = exact !== undefined ? upper - exact : Number(upper) - (current as number)
  const nearer = lowerDistance < upperDistance || lowerDistance === upperDistance && !roundHalfUp ? lower : upper
  return integerWidgetValue(nearer < first ? first : nearer > last ? last : nearer)
}

export function numericStepPrecision(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0
  const [coefficient, exponentText] = Math.abs(step).toString().toLowerCase().split('e')
  const fraction = coefficient?.split('.')[1]?.length ?? 0
  const exponent = Number(exponentText ?? 0)
  return Math.min(100, Math.max(0, fraction - exponent))
}

const quantize = (value: number): number => Math.round(value * 1e12) / 1e12

function integerValue(value: IntegerWidgetValue): bigint {
  if (isCanonicalUnsafeInteger(value)) return BigInt(value)
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0n
  return BigInt(Math.round(Math.max(Number.MIN_SAFE_INTEGER, Math.min(Number.MAX_SAFE_INTEGER, value))))
}

export function stepNumericValue(
  current: IntegerWidgetValue,
  direction: -1 | 1,
  constraints: NumericStepConstraints,
): IntegerWidgetValue {
  if (constraints.integer) {
    const value = integerValue(current)
    return integerWidgetValue(nextIntegerValue(value, direction, constraints) ?? value)
  }
  const numericCurrent = typeof current === 'number' ? current : 0
  const stepped = Number((numericCurrent + direction * constraints.step).toFixed(
    Math.max(numericStepPrecision(Math.abs(numericCurrent)), numericStepPrecision(constraints.step)),
  ))
  // A step that would pass a limit goes to the nearest special value beyond it, if any.
  if (direction === 1 && stepped > constraints.max) {
    const special = constraints.special.find((value) => value > constraints.max && value > numericCurrent)
    if (special !== undefined) return special
  }
  if (direction === -1 && stepped < constraints.min) {
    const below = constraints.special.filter((value) => value < constraints.min && value < numericCurrent)
    if (below.length > 0) return below[below.length - 1]!
  }
  return Math.min(constraints.max, Math.max(constraints.min, stepped))
}

/** A press that moves less than this many screen pixels is a click, not a drag. */
export const NUMBER_DRAG_THRESHOLD = 4
const NUMBER_DRAG_SLOW_DISTANCE = 100
const NUMBER_DRAG_PIXELS_PER_STEP = 4

/**
 * Steps a sideways drag is worth, from its signed screen distance to the
 * press point: one step per 4 px for the first 100 px, then
 * 25 + ((d - 100) / 4)^2, so a long throw covers a large range while small
 * moves stay exact. Returning to the press point gives zero.
 */
export function numberDragSteps(distance: number): number {
  const reach = Math.abs(distance)
  const steps = reach <= NUMBER_DRAG_SLOW_DISTANCE
    ? Math.floor(reach / NUMBER_DRAG_PIXELS_PER_STEP)
    : NUMBER_DRAG_SLOW_DISTANCE / NUMBER_DRAG_PIXELS_PER_STEP
      + Math.floor(((reach - NUMBER_DRAG_SLOW_DISTANCE) / NUMBER_DRAG_PIXELS_PER_STEP) ** 2)
  return distance < 0 ? -steps : steps
}

/** The value a drag of `distance` screen pixels gives, from the value at the press; Shift is ten times faster. */
export function dragNumericValue(
  start: IntegerWidgetValue,
  distance: number,
  constraints: NumericStepConstraints,
  fast = false,
): IntegerWidgetValue {
  const steps = numberDragSteps(distance) * (fast ? 10 : 1)
  // No step yet leaves the value as it was, so a special value outside the limits is not moved.
  if (steps === 0) return start
  if (constraints.integer) {
    const min = constraints.min ?? MIN_INTEGER_WIDGET_VALUE
    const max = constraints.max ?? MAX_INTEGER_WIDGET_VALUE
    const moved = integerValue(start) + BigInt(steps) * constraints.step
    return integerWidgetValue(moved < min ? min : moved > max ? max : moved)
  }
  const numericStart = typeof start === 'number' ? start : 0
  if (steps === 0) return numericStart
  const moved = Number((numericStart + steps * constraints.step).toFixed(
    Math.max(numericStepPrecision(Math.abs(numericStart)), numericStepPrecision(constraints.step)),
  ))
  return Math.min(constraints.max, Math.max(constraints.min, moved))
}

function randomBits96(random: () => number): bigint {
  const chunk = (): bigint => BigInt(Math.floor(Math.max(0, Math.min(0.9999999999999999, random())) * 0x100000000))
  return (chunk() << 64n) | (chunk() << 32n) | chunk()
}

/** Seed-style randomization: INT ignores step; FLOAT samples the declared step grid. */
export function randomNumericValue(
  constraints: NumericStepConstraints,
  random: () => number = Math.random,
): IntegerWidgetValue {
  if (constraints.integer) {
    const min = constraints.min ?? 0n
    const declaredMax = constraints.max ?? MAX_SAFE_INTEGER
    const max = declaredMax < min ? min : declaredMax
    const span = max - min + 1n
    const offset = (randomBits96(random) * span) >> 96n
    return integerWidgetValue(min + offset)
  }
  const min = Number.isFinite(constraints.min) ? constraints.min : 0
  const max = Number.isFinite(constraints.max) ? constraints.max : min + 1
  let points = Math.max(0, Math.floor(quantize((max - min) / constraints.step)))
  while (points > 0 && quantize(min + points * constraints.step) > max) points--
  const value = quantize(min + Math.floor(random() * (points + 1)) * constraints.step)
  return Math.min(max, Math.max(min, value))
}

/** Read-only numeric rows do not inherit an editor's step precision. */
export function formatReadOnlyWidgetValue(value: unknown, spec: WidgetSpec): string {
  if (spec.element !== undefined && Array.isArray(value)) return formatReadOnlyValue(value).replace(/\n/g, ', ')
  return specialValueLabel(value, spec)
    ?? (typeof value === 'number' && isNumberWidget(spec)
      ? formatReadOnlyValue(value) : formatWidgetValue(value, spec))
}

/** Unit text is kept outside editable and copied numeric text. */
export function numberWidgetUnit(spec: Pick<WidgetSpec, 'widgetType' | 'options'>): string {
  const unit = spec.options['unit']
  return isNumberWidget(spec) && typeof unit === 'string' && unit !== ''
    ? `${spec.options['unitSpace'] === true ? ' ' : ''}${unit}` : ''
}

export function formatWidgetDisplayValue(value: unknown, spec: Pick<WidgetSpec, 'widgetType' | 'options'>): string {
  const text = formatWidgetValue(value, spec)
  return (typeof value === 'number' || isCanonicalUnsafeInteger(value)) && specialValueLabel(value, spec) === undefined
    ? text + numberWidgetUnit(spec) : text
}

export function formatWidgetValue(value: unknown, spec: Pick<WidgetSpec, 'widgetType' | 'options'>, showSpecialLabel = true): string {
  const special = showSpecialLabel ? specialValueLabel(value, spec) : undefined
  if (special !== undefined) return special
  const stored = widgetValueOf(spec)
  if (stored === 'decimal' && typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value)
    const declared = spec.options['precision']
    const precision = typeof declared === 'number' && Number.isInteger(declared) && declared >= 0 && declared <= 100 ? declared : 6
    const rounded = precision === 0 ? Math.round(value) : Number(value.toFixed(precision))
    const shown = String(rounded)
    return Number.isInteger(rounded) && precision !== 0 && !shown.includes('e') ? `${shown}.0` : shown
  }
  if (stored === 'integer' && typeof value === 'number' && Number.isFinite(value)) return String(Math.round(value))
  if (stored === 'integer' && isCanonicalUnsafeInteger(value)) return value
  if (spec.widgetType === 'COMBO' && isComboValue(value)) {
    return comboOptionLabel(value, spec)
  }
  if (spec.widgetType === 'MULTI_COMBO' && Array.isArray(value)) {
    return value.map((item) => typeof item === 'string' || typeof item === 'number'
      ? comboOptionLabel(item, spec)
      : String(item)).join(', ')
  }
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return value === null ? 'null' : ''
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}
