/**
 * Core widget kinds + compact views: INT, FLOAT, STRING, BOOLEAN, COMBO,
 * COLOR, ASSET, MOUNT.
 *
 * Semantics (WidgetKind) and presentation (WidgetView) are separate by
 * contract. The string kind declares its default view from the multiline
 * hint so view selection stays descriptor-driven.
 */

import type {
  CompactState,
  Diagnostic,
  Json,
  JsonObject,
  PackActivationApi,
  PreviewRenderer,
  SceneBuilder,
  WidgetKind,
  WidgetRegistry,
  WidgetSpec,
  WidgetView,
  IntegerWidgetValue,
  SaveTarget,
  ProjectDefaultTarget,
} from '@dinkster/core'
import { isSaveTarget, isProjectDefaultTarget, comboOptionLabel, diag, EMPTY_COMPOSITOR_RECIPE, formatReadOnlyValue, formatWidgetValue, isCanonicalUnsafeInteger, isComboValue, isCompositorRecipe, isIntegerWidgetValue, isPrimitiveListWidgetValue, normalizedComboOptions, numericStepConstraints, numericStepPrecision, specialValueLabel, t } from '@dinkster/core'

// ---------------------------------------------------------------------------
// Kind helpers
// ---------------------------------------------------------------------------

const numberSchema = {
  version: 1,
  validate: (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v),
}
const stringSchema = {
  version: 1,
  validate: (v: unknown): v is string => typeof v === 'string',
}
const booleanSchema = {
  version: 1,
  validate: (v: unknown): v is boolean => typeof v === 'boolean',
}

export interface AssetRef {
  readonly digest: string
  readonly name: string
  readonly size: number
  readonly mediaType: string
  readonly virtualPath: string
}

const isAssetRef = (v: unknown): v is AssetRef => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const asset = v as Partial<AssetRef>
  return typeof asset.digest === 'string' && /^blake3:[0-9a-f]{64}$/.test(asset.digest) &&
    typeof asset.name === 'string' && typeof asset.size === 'number' && Number.isSafeInteger(asset.size) && asset.size >= 0 &&
    typeof asset.mediaType === 'string' && typeof asset.virtualPath === 'string'
}

/** Backend mount-id grammar (names.py family): lowercase, dash/underscore separated. */
const MOUNT_ID_RE = /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/

const num = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback

function rangeDiags(value: number, spec: WidgetSpec, type: string): Diagnostic[] {
  // A declared special value is allowed outside the limits.
  if (specialValueLabel(value, spec) !== undefined) return []
  const out: Diagnostic[] = []
  const min = spec.options['min']
  const max = spec.options['max']
  if (typeof min === 'number' && value < min) {
    out.push(diag('warning', 'schema', `widget.${type}.belowMin`, `${value} < min ${min}`))
  }
  if (typeof max === 'number' && value > max) {
    out.push(diag('warning', 'schema', `widget.${type}.aboveMax`, `${value} > max ${max}`))
  }
  return out
}

function integerRangeDiags(value: IntegerWidgetValue, spec: WidgetSpec): Diagnostic[] {
  if (typeof value === 'number') {
    return [
      ...(Number.isInteger(value) ? [] : [diag('warning', 'schema', 'widget.INT.notInteger', `${value} is not an integer`)]),
      ...rangeDiags(value, spec, 'INT'),
    ]
  }
  const out: Diagnostic[] = []
  const numeric = BigInt(value)
  if (specialValueLabel(numeric, spec) !== undefined) return out
  const min = spec.options['min']
  const max = spec.options['max']
  if ((Number.isSafeInteger(min) || isCanonicalUnsafeInteger(min)) && numeric < BigInt(min as number | string)) {
    out.push(diag('warning', 'schema', 'widget.INT.belowMin', `${value} < min ${String(min)}`))
  }
  if ((Number.isSafeInteger(max) || isCanonicalUnsafeInteger(max)) && numeric > BigInt(max as number | string)) {
    out.push(diag('warning', 'schema', 'widget.INT.aboveMax', `${value} > max ${String(max)}`))
  }
  return out
}

// ---------------------------------------------------------------------------
// Kinds
// ---------------------------------------------------------------------------

export const intKind: WidgetKind<IntegerWidgetValue> = {
  type: 'INT',
  valueSchema: { version: 1, validate: isIntegerWidgetValue },
  defaultValue: (spec) => isIntegerWidgetValue(spec.default)
    ? spec.default
    : isIntegerWidgetValue(spec.options['min']) ? spec.options['min'] : 0,
  validate: (value, spec) => integerRangeDiags(value, spec),
  defaultView: (spec) => spec.options['display'] === 'color' ? 'core.integerColor' : 'core.number',
  representations: (spec) => spec.options['display'] === 'color' ? {
    default: 'color',
    userSwitchable: true,
    representations: [
      { id: 'color', displayName: 'Color', widget: { ...spec } },
      { id: 'number', displayName: 'Number', widget: { ...spec, options: { ...spec.options, display: 'number' } } },
    ],
  } : undefined,
}

/**
 * NumberWidget edits quantize by positive round, then toFixed(precision), then
 * clamp to bounds; absent precision uses max(0, -floor(log10(round))). False or
 * absent round preserves parsed precision. Step and display formatting do not
 * round stored values. The app commit gate owns this editing-only conversion.
 */
export const floatKind: WidgetKind<number> = {
  type: 'FLOAT',
  valueSchema: numberSchema,
  defaultValue: (spec) => num(spec.default, num(spec.options['min'], 0)),
  validate: (value, spec) => rangeDiags(value, spec, 'FLOAT'),
  defaultView: (spec) => spec.options['display'] === 'slider' && floatSliderView.isCompatible(spec)
    ? 'core.slider' : 'core.number',
}

export const stringKind: WidgetKind<string> = {
  type: 'STRING',
  valueSchema: stringSchema,
  defaultValue: (spec) => (typeof spec.default === 'string' ? spec.default : ''),
  validate: () => [],
  // The multiline hint picks the DEFAULT view; the user may switch views
  // freely (same value shape) - the old forced multiline/singleline split
  // is a default, not a wall.
  defaultView: (spec) => (spec.options['multiline'] === true ? 'core.text' : 'core.line'),
}

export const secretKind: WidgetKind<string> = {
  type: 'SECRET',
  valueSchema: stringSchema,
  defaultValue: (spec) => typeof spec.default === 'string' ? spec.default : '',
  validate: (value) => value === '' || (value.length <= 128 && /^[A-Za-z_]/.test(value) && !/[^A-Za-z0-9_.-]/.test(value)) ? []
    : [diag('error', 'schema', 'widget.SECRET.invalid', 'Choose a secret name')],
  defaultView: () => 'core.secret',
}

export const buttonKind: WidgetKind<null> = {
  type: 'BUTTON',
  valueSchema: { version: 1, validate: (value): value is null => value === null },
  defaultValue: () => null,
  validate: () => [],
  defaultView: () => 'core.button',
}

export const imageCompareKind: WidgetKind<null> = {
  type: 'IMAGECOMPARE',
  valueSchema: { version: 1, validate: (value): value is null => value === null },
  defaultValue: () => null,
  validate: () => [],
  defaultView: () => 'core.imageCompare',
}

export const videoFramesKind: WidgetKind<null> = {
  ...imageCompareKind,
  type: 'VIDEO_FRAMES',
  defaultView: () => 'core.videoFrames',
}

/** The painter: an editor row that writes a mask file; it has no value of its own. */
export const painterKind: WidgetKind<Json> = {
  type: 'PAINTER',
  valueSchema: { version: 1, validate: (value): value is Json => value === null || isAssetRef(value) },
  defaultValue: () => null,
  validate: () => [],
  defaultView: () => 'core.painter',
}

export const cameraAngleKind: WidgetKind<string> = {
  type: 'CAMERA_ANGLE_VIEW',
  valueSchema: stringSchema,
  defaultValue: () => '',
  validate: () => [],
  defaultView: () => 'core.cameraAngle',
}

export { isSaveTarget, isProjectDefaultTarget } from '@dinkster/core'

export const saveTargetKind: WidgetKind<SaveTarget | ProjectDefaultTarget | null> = {
  type: 'SAVE_TARGET',
  valueSchema: {
    version: 1,
    validate: (value): value is SaveTarget | ProjectDefaultTarget | null =>
      value === null || isSaveTarget(value) || isProjectDefaultTarget(value),
  },
  defaultValue: (spec) => isSaveTarget(spec.default) || isProjectDefaultTarget(spec.default) ? { ...spec.default } : null,
  validate: () => [],
  defaultView: () => 'core.saveTarget',
}

export type BoundingBox = { x: number; y: number; width: number; height: number }

export const boundingBoxKind: WidgetKind<BoundingBox> = {
  type: 'BOUNDING_BOX',
  valueSchema: {
    version: 1,
    validate: (value: unknown): value is BoundingBox => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
      const box = value as Record<string, unknown>
      return ['x', 'y', 'width', 'height'].every((key) => typeof box[key] === 'number' && Number.isFinite(box[key]))
    },
  },
  defaultValue: (spec) => boundingBoxKind.valueSchema.validate(spec.default)
    ? { ...spec.default } : { x: 0, y: 0, width: 512, height: 512 },
  validate: (box) => Object.values(box).every(Number.isSafeInteger) && box.x >= 0 && box.y >= 0 && box.width > 0 && box.height > 0
    ? [] : [diag('error', 'schema', 'widget.BOUNDING_BOX.invalid', t('boundingBoxWidget.invalid'))],
  defaultView: () => 'core.boundingBox',
}

export const booleanKind: WidgetKind<boolean> = {
  type: 'BOOLEAN',
  valueSchema: booleanSchema,
  defaultValue: (spec) => spec.default === true,
  validate: () => [],
  defaultView: () => 'core.toggle',
}

export const markdownKind: WidgetKind<string> = {
  type: 'MARKDOWN',
  valueSchema: stringSchema,
  defaultValue: (spec) => typeof spec.default === 'string' ? spec.default : '',
  validate: () => [],
  defaultView: () => 'core.markdown',
}

/**
 * refreshComboInNodes replaces option vocabulary in root and nested graphs,
 * even with an empty list, without rewriting stored selections. Schema refresh
 * owns that replacement; defaultValue is only for newly created inputs.
 */
export const comboKind: WidgetKind<Json> = {
  type: 'COMBO',
  // NaN/Infinity are not JSON numbers: they cannot round-trip a document.
  valueSchema: { version: 1, validate: isComboValue },
  defaultValue: (spec) => {
    if (comboKind.valueSchema.validate(spec.default)) return spec.default
    for (const option of normalizedComboOptions(spec)) {
      const value = option.value
      if (comboKind.valueSchema.validate(value)) return value
    }
    return ''
  },
  validate: (value, spec) => {
    if (spec.editableOptions === true) return []
    // Out-of-vocabulary severity split (v13 joint pin, frontend-owned per
    // the v9 combo contract): a STATIC-only combo's options are the whole
    // vocabulary, so a value outside it is error-grade; a REMOTE combo's
    // static options are a startup-frozen snapshot that may be stale, so
    // membership failure only warns. A remote combo with no static list
    // has no local vocabulary at all - anything validates locally.
    const options = normalizedComboOptions(spec)
    if (options.length === 0 && !Array.isArray(spec.options['options'])) return []
    if (options.some((option) => option.value === value)) return []
    // A list a lookup gave is help for editing: the stored choice is kept and
    // marked, and the run decides whether it is valid.
    if (spec.looked?.options !== undefined) {
      return [diag('warning', 'schema', 'widget.COMBO.unknownOption', `"${String(value)}" is not one of the choices.`)]
    }
    return spec.remote
      ? [diag('warning', 'schema', 'widget.COMBO.unknownOption', `'${String(value)}' is not in the last-known option snapshot (the remote list may have changed)`)]
      : [diag('error', 'schema', 'widget.COMBO.unknownOption', `'${String(value)}' is not in the option list`)]
  },
  defaultView: () => 'core.select',
}

export const multiComboKind: WidgetKind<string[]> = {
  type: 'MULTI_COMBO',
  valueSchema: { version: 1, validate: (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string') },
  defaultValue: (spec) => Array.isArray(spec.default) && spec.default.every((item) => typeof item === 'string') ? [...spec.default] as string[] : [],
  validate: (value, spec) => {
    const raw = spec.options['options']
    if (!Array.isArray(raw)) return []
    const options = normalizedComboOptions(spec).map((option) => option.value)
    return value.filter((item) => !options.includes(item)).map((item) => spec.remote
      ? diag('warning', 'schema', 'widget.MULTI_COMBO.unknownOption', `'${item}' is not in the last-known option snapshot (the remote list may have changed)`)
      : diag('error', 'schema', 'widget.MULTI_COMBO.unknownOption', `'${item}' is not in the option list`))
  },
  defaultView: () => 'core.multiSelect',
}

export const listKind: WidgetKind<Json[]> = {
  type: 'LIST',
  valueSchema: { version: 1, validate: (value: unknown): value is Json[] => Array.isArray(value) },
  defaultValue: (spec) => isPrimitiveListWidgetValue(spec.default, spec) ? [...spec.default] : [],
  validate: (value, spec) => {
    if (!isPrimitiveListWidgetValue(value, spec)) {
      return [diag('error', 'schema', 'widget.LIST.invalidElement', `Enter a JSON array of ${spec.element?.widgetType ?? 'primitive'} values.`)]
    }
    const element = spec.element!
    const kind = ({ INT: intKind, FLOAT: floatKind, STRING: stringKind } as Readonly<Record<string, WidgetKind>>)[element.widgetType]!
    return value.flatMap((item) => kind.validate(item, element))
  },
  defaultView: () => 'core.list',
}

export const colorKind: WidgetKind<string> = {
  type: 'COLOR',
  valueSchema: stringSchema,
  defaultValue: (spec) => typeof spec.default === 'string' ? spec.default : '#ffffff',
  // Preserve strings independently of the socket identity; color parsing
  // and normalization are view-only concerns.
  validate: () => [],
  defaultView: () => 'core.color',
}

export interface CurvePoint {
  readonly position: number
  readonly value: number
}

export interface CurveValue {
  readonly interpolation?: 'linear' | 'monotone_cubic' | 'step'
  readonly points: readonly CurvePoint[]
}

export function curveEditorInterpolations(options: Readonly<Record<string, unknown>>): readonly NonNullable<CurveValue['interpolation']>[] {
  return options['interpolations'] as readonly NonNullable<CurveValue['interpolation']>[] | undefined
    ?? ['linear', 'monotone_cubic', 'step']
}

const hasExactKeys = (value: object, keys: readonly string[]): boolean => {
  const actual = Object.keys(value).sort()
  return actual.length === keys.length && actual.every((key, index) => key === keys[index])
}

export function isCurveValue(value: unknown): value is CurveValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const curve = value as Partial<CurveValue>
  if (curve.interpolation !== undefined && curve.interpolation !== 'linear' && curve.interpolation !== 'monotone_cubic' && curve.interpolation !== 'step') return false
  if (!hasExactKeys(value, curve.interpolation === undefined ? ['points'] : ['interpolation', 'points'])) return false
  if (!Array.isArray(curve.points) || curve.points.length < 1 || curve.points.length > 4096) return false
  let previous = -Infinity
  return curve.points.every((point) => {
    if (typeof point !== 'object' || point === null || Array.isArray(point)) return false
    if (!hasExactKeys(point, ['position', 'value'])) return false
    const candidate = point as Partial<CurvePoint>
    const valid = typeof candidate.position === 'number' && Number.isFinite(candidate.position) &&
      typeof candidate.value === 'number' && Number.isFinite(candidate.value) && candidate.position > previous
    if (valid) previous = candidate.position!
    return valid
  })
}

// Log-domain slopes keep finite input curves from overflowing during secant construction.
interface SignedLogMagnitude {
  readonly sign: -1 | 0 | 1
  readonly logMagnitude: number
}

const ZERO_SLOPE: SignedLogMagnitude = { sign: 0, logMagnitude: -Infinity }
const LOG_THREE = Math.log(3)

const logDifferenceMagnitude = (left: number, right: number): number => {
  if (left === right) return -Infinity
  if ((left < 0) === (right < 0)) return Math.log(Math.abs(right - left))
  const high = Math.max(Math.abs(left), Math.abs(right))
  const low = Math.min(Math.abs(left), Math.abs(right))
  return Math.log(high) + Math.log1p(low / high)
}

const secant = (left: CurvePoint, right: CurvePoint): SignedLogMagnitude => {
  const direction = Math.sign(right.value - left.value) as -1 | 0 | 1
  return direction === 0
    ? ZERO_SLOPE
    : {
        sign: direction,
        logMagnitude: logDifferenceMagnitude(left.value, right.value) -
          logDifferenceMagnitude(left.position, right.position),
      }
}

const meanSlope = (
  left: SignedLogMagnitude,
  right: SignedLogMagnitude,
): SignedLogMagnitude => {
  if (left.sign === 0 || left.sign !== right.sign) return ZERO_SLOPE
  const high = Math.max(left.logMagnitude, right.logMagnitude)
  const low = Math.min(left.logMagnitude, right.logMagnitude)
  return {
    sign: left.sign,
    logMagnitude: high + Math.log1p(Math.exp(low - high)) - Math.log(2),
  }
}

const ratioLog = (slope: SignedLogMagnitude, base: SignedLogMagnitude): number =>
  slope.sign === 0 || slope.sign !== base.sign
    ? -Infinity
    : slope.logMagnitude - base.logMagnitude

const limitedRatioVector = (leftLog: number, rightLog: number): readonly [number, number] => {
  const high = Math.max(leftLog, rightLog)
  if (high === -Infinity) return [0, 0]
  const left = Math.exp(leftLog - high)
  const right = Math.exp(rightLog - high)
  const magnitude = Math.hypot(left, right)
  return [3 * left / magnitude, 3 * right / magnitude]
}

const scaledSlope = (base: SignedLogMagnitude, ratio: number): SignedLogMagnitude =>
  ratio === 0
    ? ZERO_SLOPE
    : { sign: base.sign, logMagnitude: base.logMagnitude + Math.log(ratio) }

const ordinaryTangentRatios = (
  points: readonly CurvePoint[],
): readonly (readonly [number, number])[] | undefined => {
  const secants = points.slice(1).map((point, index) =>
    (point.value - points[index]!.value) / (point.position - points[index]!.position))
  if (secants.some((value) => !Number.isFinite(value))) return undefined
  const slopes = [secants[0]!]
  for (let index = 1; index < points.length - 1; index += 1) {
    const left = secants[index - 1]!
    const right = secants[index]!
    const slope = left * right <= 0 ? 0 : (left + right) / 2
    if (!Number.isFinite(slope)) return undefined
    slopes.push(slope)
  }
  slopes.push(secants.at(-1)!)
  for (const [index, base] of secants.entries()) {
    if (base === 0) {
      slopes[index] = 0
      slopes[index + 1] = 0
      continue
    }
    const left = slopes[index]! / base
    const right = slopes[index + 1]! / base
    const magnitude = Math.hypot(left, right)
    if (!Number.isFinite(magnitude)) return undefined
    if (magnitude <= 3) continue
    slopes[index] = 3 * left / magnitude * base
    slopes[index + 1] = 3 * right / magnitude * base
    if (!Number.isFinite(slopes[index]) || !Number.isFinite(slopes[index + 1])) return undefined
  }
  const ratios = secants.map((base, index): readonly [number, number] => base === 0
    ? [0, 0]
    : [slopes[index]! / base, slopes[index + 1]! / base])
  return ratios.some(([left, right]) => !Number.isFinite(left) || !Number.isFinite(right))
    ? undefined
    : ratios
}

const logarithmicTangentRatios = (points: readonly CurvePoint[]): readonly (readonly [number, number])[] => {
  const secants = points.slice(1).map((point, index) => secant(points[index]!, point))
  const slopes: SignedLogMagnitude[] = [secants[0]!]
  for (let index = 1; index < points.length - 1; index += 1) {
    slopes.push(meanSlope(secants[index - 1]!, secants[index]!))
  }
  slopes.push(secants.at(-1)!)
  for (const [index, base] of secants.entries()) {
    if (base.sign === 0) {
      slopes[index] = ZERO_SLOPE
      slopes[index + 1] = ZERO_SLOPE
      continue
    }
    const leftLog = ratioLog(slopes[index]!, base)
    const rightLog = ratioLog(slopes[index + 1]!, base)
    const high = Math.max(leftLog, rightLog)
    const magnitude = high <= LOG_THREE
      ? Math.hypot(Math.exp(leftLog), Math.exp(rightLog))
      : Infinity
    if (magnitude <= 3) continue
    const [left, right] = limitedRatioVector(leftLog, rightLog)
    slopes[index] = scaledSlope(base, left)
    slopes[index + 1] = scaledSlope(base, right)
  }
  return secants.map((base, index) => [
    Math.exp(ratioLog(slopes[index]!, base)),
    Math.exp(ratioLog(slopes[index + 1]!, base)),
  ])
}

export function curveInterpolator(curve: CurveValue): (position: number) => number {
  const points = curve.points
  if (points.length === 1) return () => points[0]!.value
  const tangents = (curve.interpolation ?? 'linear') === 'monotone_cubic'
    ? ordinaryTangentRatios(points) ?? logarithmicTangentRatios(points)
    : []
  return (position) => {
    if (position <= points[0]!.position) return points[0]!.value
    if (position >= points.at(-1)!.position) return points.at(-1)!.value
    let low = 0
    let high = points.length - 1
    while (low < high - 1) {
      const middle = (low + high) >> 1
      if (points[middle]!.position <= position) low = middle
      else high = middle
    }
    const left = points[low]!
    const right = points[high]!
    if (curve.interpolation === 'step') return left.value
    const span = right.position - left.position
    const amount = Number.isFinite(span)
      ? (position - left.position) / span
      : (() => {
          const scale = Math.max(Math.abs(left.position), Math.abs(right.position), Math.abs(position), 1)
          return (position / scale - left.position / scale) /
            (right.position / scale - left.position / scale)
        })()
    if ((curve.interpolation ?? 'linear') === 'linear') {
      return (1 - amount) * left.value + amount * right.value
    }
    const amount2 = amount * amount
    const amount3 = amount2 * amount
    const scale = Math.max(Math.abs(left.value), Math.abs(right.value))
    if (scale === 0) return 0
    const scaledLeft = left.value / scale
    const scaledRight = right.value / scale
    const delta = scaledRight - scaledLeft
    const [leftTangent, rightTangent] = tangents[low]!
    const value = (2 * amount3 - 3 * amount2 + 1) * scaledLeft
      + (amount3 - 2 * amount2 + amount) * leftTangent * delta
      + (-2 * amount3 + 3 * amount2) * scaledRight
      + (amount3 - amount2) * rightTangent * delta
    return Math.max(Math.min(scaledLeft, scaledRight), Math.min(Math.max(scaledLeft, scaledRight), value)) * scale
  }
}

export const curveKind: WidgetKind<Json> = {
  type: 'CURVE',
  valueSchema: { version: 1, validate: (value): value is Json => isCurveValue(value) },
  defaultValue: (spec) => isCurveValue(spec.default)
    ? spec.default as unknown as Json
    : { interpolation: 'monotone_cubic', points: [{ position: 0, value: 0 }, { position: 1, value: 1 }] },
  validate: () => [],
  defaultView: () => 'core.curve',
}

export const compositorKind: WidgetKind<Json> = {
  type: 'COMPOSITOR',
  valueSchema: { version: 1, validate: (value): value is Json => isCompositorRecipe(value) },
  defaultValue: (spec) => isCompositorRecipe(spec.default)
    ? spec.default as unknown as Json
    : EMPTY_COMPOSITOR_RECIPE as unknown as Json,
  validate: () => [],
  defaultView: () => 'core.compositor',
}

/**
 * Multi-select values (typed-assets pin (5)): a list-declared asset input
 * (`list<asset<T>>` / `list<ASSET>`) stores an ARRAY of AssetRefs -
 * N selections are N descriptors in a list literal, no new server surface.
 * The value schema accepts arrays regardless of the declared type so a
 * document always LOADS; a shape/cardinality mismatch is the backend's
 * structural list-into-scalar refusal at submit, never a vanishing value.
 */
export const isAssetRefList = (v: unknown): v is readonly AssetRef[] =>
  Array.isArray(v) && v.every(isAssetRef)

/** Null is the JSON representation of an explicitly cleared optional asset. */
export const assetKind: WidgetKind<Json> = {
  type: 'ASSET',
  valueSchema: { version: 1, validate: (v: unknown, spec?: WidgetSpec): v is Json =>
    spec?.place === true
      ? v === null || typeof v === 'string' && /^mounts\/[a-z0-9][a-z0-9-]*(?:\/[^\\]+)?$/.test(v)
      : spec?.selection === true
      ? v === null || typeof v === 'string' || (spec.kind === 'model/vae' && isAssetRef(v))
      : v === null || isAssetRef(v) || isAssetRefList(v) },
  defaultValue: (spec) => assetKind.valueSchema.validate(spec.default, spec) ? spec.default as Json : null,
  validate: () => [],
  defaultView: () => 'core.asset',
}

export const audioRecordKind: WidgetKind<(AssetRef & JsonObject) | null> = {
  type: 'AUDIO_RECORD',
  valueSchema: { version: 1, validate: (value: unknown): value is (AssetRef & JsonObject) | null => value === null || (isAssetRef(value) && value.mediaType.startsWith('audio/')) },
  defaultValue: (spec) => audioRecordKind.valueSchema.validate(spec.default) ? spec.default : null,
  validate: () => [],
  defaultView: () => 'core.audioRecord',
}

export const webcamKind: WidgetKind<(AssetRef & JsonObject) | null> = {
  type: 'WEBCAM',
  valueSchema: { version: 1, validate: (value: unknown): value is (AssetRef & JsonObject) | null => value === null || (isAssetRef(value) && value.mediaType.startsWith('image/')) },
  defaultValue: (spec) => webcamKind.valueSchema.validate(spec.default) ? spec.default : null,
  validate: () => [],
  defaultView: () => 'core.webcam',
}

export const mountKind: WidgetKind<string | null> = {
  type: 'MOUNT',
  valueSchema: { version: 1, validate: (value: unknown): value is string | null => value === null || typeof value === 'string' },
  defaultValue: (spec) => typeof spec.default === 'string' ? spec.default : null,
  validate: (value) => value === null || (typeof value === 'string' && MOUNT_ID_RE.test(value)) ? []
    : [diag('warning', 'schema', 'widget.MOUNT.invalid', 'Mount must be a mount id or null for the default output mount')],
  defaultView: () => 'core.mount',
}

const isJsonObject = (value: unknown): value is Record<string, Json> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const load3dKind: WidgetKind<Json> = {
  type: 'LOAD_3D',
  valueSchema: { version: 1, validate: (value): value is Json => isJsonObject(value) },
  defaultValue: (spec) => isJsonObject(spec.default) ? spec.default : {},
  validate: () => [],
  defaultView: () => 'core.load3d',
}

const finiteField = (value: unknown): boolean =>
  value === undefined || (typeof value === 'number' && Number.isFinite(value))

const integerField = (value: unknown): boolean =>
  value === undefined || (typeof value === 'number' && Number.isSafeInteger(value))

export const videoEditKind: WidgetKind<Json> = {
  type: 'VIDEO_EDIT',
  // Unknown object fields are imported workflow data. They remain valid so
  // editing one known section never makes another producer's data disappear.
  valueSchema: { version: 1, validate: (value): value is Json => isJsonObject(value) },
  defaultValue: (spec) => isJsonObject(spec.default) ? spec.default : {},
  validate: (value) => {
    const edit = value as Record<string, Json>
    const diagnostics: Diagnostic[] = []
    if (edit.trim !== undefined && (!isJsonObject(edit.trim)
      || !finiteField(edit.trim.start_time) || !finiteField(edit.trim.duration))) {
      diagnostics.push(diag('warning', 'schema', 'widget.VIDEO_EDIT.invalidTrim', 'trim must contain finite start_time and duration values'))
    }
    if (edit.crop !== undefined && (!isJsonObject(edit.crop)
      || !integerField(edit.crop.x) || !integerField(edit.crop.y)
      || !integerField(edit.crop.width) || !integerField(edit.crop.height))) {
      diagnostics.push(diag('warning', 'schema', 'widget.VIDEO_EDIT.invalidCrop', 'crop must contain integer x, y, width, and height values'))
    }
    return diagnostics
  },
  defaultView: () => 'core.videoEdit',
}

// ---------------------------------------------------------------------------
// Compact views
// ---------------------------------------------------------------------------

/** Shared compact layout: non-overlapping label/value/control zones. */
function compactRow(
  ctx: SceneBuilder,
  label: string,
  value: string,
  state: CompactState,
  action: string,
  placeholder = false,
  valueStyle: Readonly<Record<string, unknown>> = {},
): void {
  ctx.rect(0, 0, 1, 1, { role: 'widgetBackground', focused: state.focused, connected: state.connected })
  // The view-internal label is usually '' (the painter draws the real row
  // label in its own zone); an empty label must not reserve value space.
  if (label !== '') ctx.text(0, 0, label, { role: 'widgetLabel', width: 0.42 })
  ctx.text(1, 0, value, {
    role: 'widgetValue', align: 'right', width: label === '' ? 1 : 0.58,
    truncated: state.truncated ?? false, ...(placeholder ? { placeholder: true } : {}),
    ...valueStyle,
  })
  if (!state.readonly) ctx.hitRegion(0, 0, 1, 1, action)
}

/** An item's text on a row's one painted line: its line breaks read as spaces. */
const oneLine = (text: string): string => text.replace(/\r\n|[\r\n]/gu, ' ')

/** A list's readout: its count, then each item on its own line with its position. */
const positioned = (count: string, items: readonly string[]): string[] =>
  [count, ...items.map((item, index) => `${index + 1}. ${item}`)]

const fmt = (v: unknown): string =>
  typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '.0')) : String(v ?? '')

/** FLOAT compact text keeps schema precision as its minimum, never hiding a nonzero value. */
export function formatCompactFloat(value: number, spec: WidgetSpec): string {
  return formatWidgetValue(value, spec)
}

export { numericStepPrecision }

function makeCompactView<V extends Json>(id: string, kind: string, rows = 1): WidgetView<V> {
  return {
    id,
    kind,
    isCompatible: () => true,
    measure: () => ({ rows }),
    drawCompact(ctx, value, spec, state) {
      const label = (spec.options['display_name'] as string | undefined) ?? ''
      compactRow(ctx, label, fmt(value), state, `widget.edit`)
    },
  }
}

function numericRangeFraction(value: number, spec: WidgetSpec): number | undefined {
  const min = spec.options['min']
  const max = spec.options['max']
  if (typeof min !== 'number' || typeof max !== 'number'
    || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) return undefined
  if (Number.isNaN(value)) return undefined
  if (value <= min) return 0
  if (value >= max) return 1
  const span = max - min
  const fraction = Number.isFinite(span)
    ? (value - min) / span
    : (value / 2 - min / 2) / (max / 2 - min / 2)
  return Math.max(0, Math.min(1, fraction))
}

function drawCompactNumber(
  ctx: SceneBuilder,
  value: number | string,
  spec: WidgetSpec,
  state: CompactState,
  formatted: string,
  slider = spec.options['display'] === 'slider',
): void {
  const fraction = slider && typeof value === 'number'
    ? numericRangeFraction(value, spec)
    : undefined
  if (fraction !== undefined) {
    ctx.rect(0, 0, fraction, 1, { role: 'numericRangeFill', fraction })
  }
  const label = (spec.options['display_name'] as string | undefined) ?? ''
  // An empty number shows its hint when it declares one, otherwise nothing.
  const empty = value === null || value === undefined
  const hint = spec.options['placeholder']
  compactRow(ctx, label, empty ? (typeof hint === 'string' ? hint : '') : formatted, state, 'widget.edit',
    empty && typeof hint === 'string')
}

export const numberView: WidgetView<IntegerWidgetValue> = {
  ...makeCompactView<IntegerWidgetValue>('core.number', 'INT'),
  drawCompact(ctx, value, spec, state) {
    drawCompactNumber(ctx, value, spec, state, formatWidgetValue(value, spec))
  },
}
export const floatNumberView: WidgetView<number> = {
  ...makeCompactView<number>('core.number', 'FLOAT'),
  drawCompact(ctx, value, spec, state) {
    drawCompactNumber(ctx, value, spec, state, formatCompactFloat(value, spec), false)
  },
}
export const floatSliderView: WidgetView<number> = {
  ...makeCompactView<number>('core.slider', 'FLOAT'),
  isCompatible(spec) {
    const { min, max } = spec.options
    return typeof min === 'number' && typeof max === 'number'
      && Number.isFinite(min) && Number.isFinite(max) && max > min && Number.isFinite(max - min)
  },
  drawCompact(ctx, value, spec, state) {
    drawCompactNumber(ctx, value, spec, state, formatCompactFloat(value, spec), true)
  },
}
export const buttonView: WidgetView<null> = {
  ...makeCompactView<null>('core.button', 'BUTTON'),
  drawCompact(ctx, _value, spec, state) {
    ctx.rect(0, 0, 1, 1, { role: 'widgetBackground', focused: state.focused, connected: state.connected })
    ctx.text(0, 0, typeof spec.options['display_name'] === 'string' ? spec.options['display_name'] : 'Button', { role: 'widgetValue', width: 1 })
    if (!state.readonly && spec.options['disabled'] !== true) ctx.hitRegion(0, 0, 1, 1, 'widget.edit')
  },
  editorUi(context) {
    const data = isJsonObject(context.data) ? context.data : {}
    const widget = isJsonObject(data.widget) ? data.widget : {}
    const options = isJsonObject(widget.options) ? widget.options : {}
    const command = typeof options.command === 'string' ? options.command : 'core.unavailable-button'
    return {
      version: 1,
      root: {
        kind: 'action', key: 'core.button',
        label: typeof options.display_name === 'string' ? options.display_name : 'Button',
        ...(typeof options.icon === 'string' ? { icon: options.icon } : {}),
        command,
        payload: { value: data.value ?? null, target: data.target ?? null },
        disabled: options.disabled === true || typeof options.command !== 'string',
      },
    }
  },
}
export const lineView: WidgetView<string> = {
  ...makeCompactView<string>('core.line', 'STRING'),
  drawCompact(ctx, value, spec, state) {
    const label = (spec.options['display_name'] as string | undefined) ?? ''
    const placeholder = value === '' && typeof spec.options['placeholder'] === 'string'
    const text = placeholder ? spec.options['placeholder'] as string : formatWidgetValue(value, spec)
    const first = text.split(/\r\n|[\r\n]/u)[0]!
    compactRow(ctx, label, first === text ? text : first + '...', state, 'widget.edit', placeholder)
  },
}
export const markdownView: WidgetView<string> = {
  ...makeCompactView<string>('core.markdown', 'MARKDOWN'),
  drawCompact(ctx, value, spec, state) {
    const label = (spec.options['display_name'] as string | undefined) ?? ''
    // The source as stored, never rendered: its first line with visible
    // text, then how many lines it has, counting blank ones and a CRLF as
    // one break. `suffix` stays whole while the line is shortened; `count`
    // stands alone when too little of the line would remain.
    const lines = (typeof value === 'string' ? value : formatWidgetValue(value, spec)).split(/\r\n|[\r\n]/u)
    const first = lines.find((line) => /\S/u.test(line))
    if (first === undefined) {
      compactRow(ctx, label, 'Empty', state, 'widget.edit', true)
      return
    }
    if (lines.length === 1) {
      compactRow(ctx, label, first, state, 'widget.edit')
      return
    }
    const count = t('widgetSummary.lines', { count: lines.length })
    const suffix = ` (${count})`
    compactRow(ctx, label, first + suffix, state, 'widget.edit', false, { suffix, count })
  },
}
/** Multiline preview: canonical lines are emitted independently for row clipping. */
export const textView: WidgetView<string> = {
  ...makeCompactView<string>('core.text', 'STRING', 2),
  drawCompact(ctx, value, spec, state) {
    const placeholder = value === '' && typeof spec.options['placeholder'] === 'string'
    const lines = placeholder
      ? [spec.options['placeholder'] as string]
      : formatWidgetValue(value, spec).split('\n')
    ctx.rect(0, 0, 1, Math.max(2, lines.length), {
      role: 'widgetBackground', focused: state.focused, connected: state.connected,
    })
    for (const [row, line] of lines.entries()) {
      ctx.text(0, row, line, {
        role: 'widgetValue', width: 1, truncated: state.truncated ?? false,
        ...(placeholder ? { placeholder: true } : {}),
      })
    }
    if (!state.readonly) ctx.hitRegion(0, 0, 1, Math.max(2, lines.length), 'widget.edit')
  },
}
/** Custom toggle labels (wire v10): labelOn/labelOff replace true/false. */
export const toggleView: WidgetView<boolean> = {
  ...makeCompactView<boolean>('core.toggle', 'BOOLEAN'),
  drawCompact(ctx, value, spec, state) {
    const label = (spec.options['display_name'] as string | undefined) ?? ''
    const custom = spec.options[value ? 'labelOn' : 'labelOff']
    const text = typeof custom === 'string' && custom !== '' ? custom : fmt(value)
    ctx.rect(1, 0, 0, 1, { role: 'toggleAffordance', checked: value })
    compactRow(ctx, label, text, state, 'widget.edit', false, { reserveRight: 24 })
  },
}
export const selectView: WidgetView<Json> = {
  ...makeCompactView<Json>('core.select', 'COMBO'),
  drawCompact(ctx, value, spec, state) {
    const label = (spec.options['display_name'] as string | undefined) ?? ''
    if (value === '' && typeof spec.options['placeholder'] === 'string') {
      compactRow(ctx, label, spec.options['placeholder'], state, 'widget.edit', true)
      return
    }
    ctx.rect(1, 0, 0, 1, { role: 'comboChevron' })
    compactRow(ctx, label, formatWidgetValue(value, spec), state, 'widget.edit')
  },
}
export const multiSelectView: WidgetView<string[]> = {
  ...makeCompactView<string[]>('core.multiSelect', 'MULTI_COMBO'),
  drawCompact(ctx, value, spec, state) {
    const label = (spec.options['display_name'] as string | undefined) ?? ''
    if (value.length === 0) {
      compactRow(ctx, label, t('widgetSummary.noSelections'), state, 'widget.edit', true)
      return
    }
    // Stored order, duplicates and values missing from the options all stay;
    // `items` lets the painter show as many as fit and count the rest, and
    // `count` stands alone when not even the first one fits.
    const items = multiSelectLabels(value, spec).map(oneLine)
    compactRow(ctx, label, items.join(', '), state, 'widget.edit', false,
      { items, count: t('widgetSummary.selected', { count: value.length }) })
  },
  readout: (value, spec) => value.length === 0
    ? [t('widgetSummary.noSelections')]
    : positioned(t('widgetSummary.selected', { count: value.length }), multiSelectLabels(value, spec)),
}

/** Each stored choice by its option's label; a value no longer offered keeps its own text. */
function multiSelectLabels(value: readonly Json[], spec: WidgetSpec): string[] {
  return value.map((item) => typeof item === 'string' || typeof item === 'number'
    ? comboOptionLabel(item, spec)
    : String(item))
}

/**
 * Read-only list items use number formatting without the element's step.
 * An empty string shows as "" so it cannot pass for a missing item.
 */
const listItemText = (item: Json): string => typeof item === 'number'
  ? formatReadOnlyValue(item)
  : typeof item === 'string' ? (item === '' ? '""' : item) : JSON.stringify(item)

export const listView: WidgetView<Json[]> = {
  ...makeCompactView<Json[]>('core.list', 'LIST'),
  drawCompact(ctx, value, spec, state) {
    const label = (spec.options['display_name'] as string | undefined) ?? ''
    if (!Array.isArray(value) || value.length === 0) {
      compactRow(ctx, label, Array.isArray(value) ? 'Empty' : JSON.stringify(value), state, 'widget.edit', Array.isArray(value))
      return
    }
    // `items` lets the painter show as many values as fit and count the
    // rest; `count` stands alone when not even the first one fits.
    const items = value.map((item) => oneLine(typeof item === 'number'
      ? spec.element !== undefined ? formatWidgetValue(item, spec.element) : formatReadOnlyValue(item)
      : listItemText(item)))
    compactRow(ctx, label, items.join(', '), state, 'widget.edit', false,
      { items, count: t('widgetSummary.items', { count: value.length }) })
  },
  readout: (value) => !Array.isArray(value) ? [JSON.stringify(value)]
    : value.length === 0 ? ['Empty']
    : positioned(t('widgetSummary.items', { count: value.length }), value.map(listItemText)),
}
export const colorView: WidgetView<string> = {
  ...makeCompactView<string>('core.color', 'COLOR'),
  drawCompact(ctx, value, spec, state) {
    const label = (spec.options['display_name'] as string | undefined) ?? ''
    // `swatch` asks the painter for a square of the color directly before its
    // code; text that is not a color code gets no square.
    compactRow(ctx, label, value, state, 'widget.edit', false,
      /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value) ? { swatch: value } : {})
  },
}
export function integerColorHex(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffff
    ? `#${value.toString(16).padStart(6, '0')}` : undefined
}

export const integerColorView: WidgetView<IntegerWidgetValue> = {
  ...makeCompactView<IntegerWidgetValue>('core.integerColor', 'INT'),
  isCompatible: (spec) => spec.options['display'] === 'color',
  drawCompact(ctx, value, spec, state) {
    const hex = integerColorHex(value)
    if (hex === undefined) numberView.drawCompact(ctx, value, spec, state)
    else colorView.drawCompact(ctx, hex, spec, state)
  },
}

export const curveView: WidgetView<Json> = {
  id: 'core.curve',
  kind: 'CURVE',
  isCompatible: () => true,
  measure: () => ({ rows: 2 }),
  readout(value, spec) {
    if (!isCurveValue(value)) return []
    const kinds = curveEditorInterpolations(spec.options)
    const interpolation = kinds.length === 1 ? kinds[0] : value.interpolation ?? 'linear'
    return [`${value.points.length} ${value.points.length === 1 ? 'point' : 'points'}, ${t(interpolation === 'step' ? 'inNodeCurve.step' : interpolation === 'linear' ? 'inNodeCurve.linear' : 'inNodeCurve.monotoneCubic')}`]
  },
  drawCompact(ctx, value, spec, state) {
    ctx.rect(0, 0, 1, 2, { role: 'widgetBackground', focused: state.focused, connected: state.connected })
    // A wire decides a connected curve: what it brought is drawn, and nothing before a run.
    const stored = isCurveValue(value) ? value
      : state.connected ? undefined : curveKind.defaultValue(spec) as unknown as CurveValue
    const kinds = curveEditorInterpolations(spec.options)
    const curve = stored === undefined ? undefined : kinds.length === 1 ? { ...stored, interpolation: kinds[0]! } : stored
    const points = curve?.points ?? []
    const interpolate = curve === undefined ? undefined : curveInterpolator(curve)
    const samples = interpolate === undefined ? []
      : Array.from({ length: 64 }, (_, index) => Math.max(0, Math.min(1, interpolate(index / 63))))
    // The sketch spans the plot's range, 0 to 1, so the held ends show.
    samples.forEach((sample, index) => ctx.rect(index / 63, 1.8 - sample * 1.6, 0.02, 0.08, { role: 'curveSample' }))
    // The folded square of the raised look: the plot in small, with its points.
    ctx.rect(0, 0, 1, 2, {
      role: 'curveSketch',
      interpolation: curve?.interpolation ?? 'linear',
      samples,
      points: points.map((point) => [point.position, point.value]),
      held: points.length === 0 ? [] : [points[0]!.position, points[points.length - 1]!.position],
    })
    ctx.text(1, 0, `${points.length} ${points.length === 1 ? 'point' : 'points'}`, { role: 'widgetValue', align: 'right', width: 1 })
    if (curve !== undefined) {
      ctx.text(0, 1, t(curve.interpolation === 'step' ? 'inNodeCurve.step' : (curve.interpolation ?? 'linear') === 'linear' ? 'inNodeCurve.linear' : 'inNodeCurve.monotoneCubic'), { role: 'curveJoin' })
    }
    if (!state.readonly) ctx.hitRegion(0, 0, 1, 2, 'widget.edit')
  },
}
export const compositorView: WidgetView<Json> = {
  id: 'core.compositor',
  kind: 'COMPOSITOR',
  isCompatible: () => true,
  measure: () => ({ rows: 2 }),
  drawCompact(ctx, value, spec) {
    const recipe = isCompositorRecipe(value) ? value : undefined
    const label = (spec.options['display_name'] as string | undefined) ?? 'Compositor'
    ctx.text(0, 0, label, { role: 'widgetLabel', width: 1 })
    ctx.text(1, 1, recipe?.documentDigest
      ? `${recipe.commands.length} document edit${recipe.commands.length === 1 ? '' : 's'}`
      : 'Run to load layers', { role: 'widgetValue', align: 'right', width: 1 })
  },
}
/** What an empty asset row asks for, from the asset's declared kind or accepted media. */
export function emptyAssetText(spec: WidgetSpec): string {
  const accept = Array.isArray(spec.options['accept']) ? spec.options['accept'].filter((item): item is string => typeof item === 'string') : []
  const family = spec.kind?.startsWith('model/') === true ? 'model'
    : spec.kind?.startsWith('media/') === true ? spec.kind.slice('media/'.length)
    : accept.length > 0 && accept.every((item) => item.startsWith(`${accept[0]!.split('/', 1)[0]}/`)) ? accept[0]!.split('/', 1)[0]
    : undefined
  return family === 'image' || family === 'mask' ? 'Choose image'
    : family === 'audio' ? 'Choose audio'
    : family === 'video' ? 'Choose video'
    : family === 'model' ? 'Choose model'
    : 'Choose file'
}

export const assetView: WidgetView<Json> = {
  ...makeCompactView<Json>('core.asset', 'ASSET'),
  drawCompact(ctx, value, spec, state) {
    const label = (spec.options['display_name'] as string | undefined) ?? ''
    if (spec.place === true && typeof value === 'string') {
      const counts = state.hostFacts?.['IMAGE_PLACES']
      const count = isJsonObject(counts) ? counts[value] : undefined
      const name = assetText(value, spec)
      compactRow(ctx, label, typeof count === 'number' ? `${name} (${t('assets.place.imageCount', { count })})` : name,
        state, 'widget.edit')
      return
    }
    if (isAssetRefList(value) && value.length > 1) {
      // Every file counts, repeated names too: as many names as fit, in
      // stored order, then how many more, or the count alone.
      const items = value.map((asset) => oneLine(asset.name))
      compactRow(ctx, label, items.join(', '), state, 'widget.edit', false,
        { items, count: t('widgetSummary.assets', { count: value.length }) })
      return
    }
    const text = assetText(value, spec)
    const populated = ((spec.selection === true || spec.place === true) && typeof value === 'string') || isAssetRef(value)
      || (isAssetRefList(value) && value.length > 0)
    compactRow(ctx, label, text, state, 'widget.edit', !populated)
  },
  readout: (value, spec) => isAssetRefList(value) && value.length > 1
    ? positioned(t('widgetSummary.assets', { count: value.length }), value.map((asset) => asset.name))
    : [assetText(value, spec)],
}

/** One asset's name or a model selection as written; empty rows show only their label. */
function assetText(value: Json, spec: WidgetSpec): string {
  return spec.place === true && typeof value === 'string' ? value.slice('mounts/'.length)
    : spec.selection === true && typeof value === 'string' ? value
    : isAssetRef(value) ? value.name
    : isAssetRefList(value) && value.length > 0 ? value[0]!.name
    : ''
}
export const audioRecordView: WidgetView<Json> = {
  ...makeCompactView<Json>('core.audioRecord', 'AUDIO_RECORD'),
  drawCompact(ctx, value, spec, state) {
    compactRow(ctx, (spec.options['display_name'] as string | undefined) ?? '',
      isAssetRef(value) ? value.name : 'No clip', state, 'widget.edit', !isAssetRef(value))
  },
}
export const webcamView: WidgetView<Json> = {
  ...makeCompactView<Json>('core.webcam', 'WEBCAM'),
  drawCompact(ctx, value, spec, state) {
    compactRow(ctx, (spec.options['display_name'] as string | undefined) ?? '',
      isAssetRef(value) ? value.name : 'No frame', state, 'widget.edit', !isAssetRef(value))
  },
}
export const secretView: WidgetView<string> = {
  ...makeCompactView<string>('core.secret', 'SECRET'),
  drawCompact(ctx, value, spec, state) {
    const presence = state.hostFacts?.['SECRET']
    const set = isJsonObject(presence) && Object.hasOwn(presence, value) && presence[value] === true
    const status = t(set ? 'secretWidget.set' : 'secretWidget.notSet')
    if (state.required === true && !set) ctx.rect(0, 0, 1, 1, { role: 'widgetProblem', severity: 'error' })
    const name = typeof value === 'string' ? value : ''
    compactRow(ctx, (spec.options['display_name'] as string | undefined) ?? '', `${name} ${status}`.trim(), state, 'widget.edit', false, {
      labelFirst: true,
      parts: [{ text: name }, { text: `${name ? ' ' : ''}${status}`, look: state.required === true && !set ? 'error' : 'muted' }],
    })
  },
  readout: () => [],
}

export const mountView: WidgetView<Json> = {
  ...makeCompactView<Json>('core.mount', 'MOUNT'),
  drawCompact(ctx, value, spec, state) {
    // A mount is a choice among mounts, so it is drawn as a choice row.
    ctx.rect(1, 0, 0, 1, { role: 'comboChevron' })
    compactRow(ctx, (spec.options['display_name'] as string | undefined) ?? '',
      typeof value === 'string' ? value : t('mountWidget.default'), state, 'widget.edit')
  },
}
export const load3dView: WidgetView<Json> = {
  ...makeCompactView<Json>('core.load3d', 'LOAD_3D'),
  // The value has no fixed shape that names a model or a camera, so the row
  // says what it opens rather than describing the object.
  drawCompact(ctx, _value, spec, state) {
    compactRow(ctx, (spec.options['display_name'] as string | undefined) ?? '',
      t('load3dWidget.open'), state, 'widget.edit', false, { labelFirst: true })
  },
  readout: () => [],
}

/** A crop region's two forms, longest first; undefined when the stored region is not valid. */
function boundingBoxForms(value: Json, spec: WidgetSpec): readonly [string, string] | undefined {
  if (!boundingBoxKind.valueSchema.validate(value) || boundingBoxKind.validate(value, spec).length > 0) return undefined
  const [x, y, width, height] = [value.x, value.y, value.width, value.height].map(String) as [string, string, string, string]
  return [t('widgetSummary.boundingBox', { x, y, width, height }), `${x}, ${y} / ${width} x ${height}`]
}

export const boundingBoxView: WidgetView<BoundingBox> = {
  ...makeCompactView<BoundingBox>('core.boundingBox', 'BOUNDING_BOX'),
  drawCompact(ctx, value, spec, state) {
    // `shorter` is tried when the labeled form does not fit. An invalid
    // region keeps its stored numbers and its problem; it is never shown as
    // a default rectangle.
    const forms = boundingBoxForms(value, spec)
    compactRow(ctx, (spec.options['display_name'] as string | undefined) ?? '',
      forms?.[0] ?? t('widgetSummary.invalid'), state, 'widget.edit', false,
      forms === undefined ? {} : { shorter: [forms[1]] })
  },
  readout: (value, spec) => [boundingBoxForms(value, spec)?.[0] ?? t('widgetSummary.invalid')],
}
export const imageCompareView: WidgetView<null> = {
  ...makeCompactView<null>('core.imageCompare', 'IMAGECOMPARE'),
  drawCompact(ctx, _value, spec, state) {
    compactRow(ctx, (spec.options['display_name'] as string | undefined) ?? '',
      t('imageCompareWidget.open'), state, 'widget.edit', false, { labelFirst: true })
  },
  readout: () => [],
}
export const videoFramesView: WidgetView<null> = {
  ...makeCompactView<null>('core.videoFrames', 'VIDEO_FRAMES'),
  drawCompact(ctx, _value, spec, state) {
    compactRow(ctx, (spec.options['display_name'] as string | undefined) ?? '',
      t('inNodeFrames.open'), state, 'widget.edit', false, { labelFirst: true })
  },
  readout: () => [],
}
export const painterView: WidgetView<Json> = {
  ...makeCompactView<Json>('core.painter', 'PAINTER'),
  drawCompact(ctx, _value, spec, state) {
    compactRow(ctx, (spec.options['display_name'] as string | undefined) ?? '',
      t('painterWidget.open'), state, 'widget.edit')
  },
}
export const cameraAngleView: WidgetView<string> = {
  ...makeCompactView<string>('core.cameraAngle', 'CAMERA_ANGLE_VIEW'),
  // Its editor reads the angle and zoom from other fields; this row's own
  // string means nothing to a reader.
  drawCompact(ctx, _value, spec, state) {
    compactRow(ctx, (spec.options['display_name'] as string | undefined) ?? '',
      t('cameraAngleWidget.open'), state, 'widget.edit', false, { labelFirst: true })
  },
  readout: () => [],
}
/**
 * What the host tells a closed save target row about this machine's
 * mounts, under the SAVE_TARGET key of the row's host facts: the project's
 * default output mount, the ready writable mounts, and the names the host
 * shows for mounts (Storage's place names).
 */
export interface SaveTargetFacts {
  readonly projectMount?: string
  readonly ready: readonly string[]
  readonly names?: Readonly<Record<string, string>>
}

const saveTargetFacts = (facts: Readonly<Record<string, Json>> | undefined): SaveTargetFacts | undefined => {
  const entry = facts?.['SAVE_TARGET']
  if (!isJsonObject(entry)) return undefined
  const ready = entry['ready']
  if (!Array.isArray(ready) || !ready.every((id) => typeof id === 'string')) return undefined
  const projectMount = entry['projectMount']
  const names = entry['names']
  return { ready: ready as string[], ...(typeof projectMount === 'string' ? { projectMount } : {}),
    ...(isJsonObject(names) ? { names: Object.fromEntries(Object.entries(names).filter((row): row is [string, string] => typeof row[1] === 'string')) } : {}) }
}

/**
 * The closed save target row. A target on Project default names the mount
 * it means here in italics, "Project default" while that is not known, or
 * "no output mount" when the project has none; a stored mount this machine
 * lacks is struck through, followed by the mount the run uses in italics,
 * if there is one. An empty target reads as Project default with the
 * input's default name when it declares one.
 */
// The place is what a save row says; its field name gives way first when the row is narrow.
const VALUE_FIRST = { valueFirst: true } as const

export const saveTargetView: WidgetView<SaveTarget | ProjectDefaultTarget | null> = {
  ...makeCompactView<SaveTarget | ProjectDefaultTarget | null>('core.saveTarget', 'SAVE_TARGET'),
  drawCompact(ctx, value, spec, state) {
    const label = (spec.options['display_name'] as string | undefined) ?? ''
    const facts = saveTargetFacts(state.hostFacts)
    const name = (id: string) => facts?.names?.[id] ?? id
    const projectMount = facts?.projectMount !== undefined ? name(facts.projectMount) : t(facts === undefined ? 'saveTargetWidget.projectDefault' : 'saveTargetWidget.noOutputMount')
    const declared = isSaveTarget(spec.default) || isProjectDefaultTarget(spec.default) ? spec.default : undefined
    const shown: SaveTarget | ProjectDefaultTarget | null = value === null && declared !== undefined ? { prefix: declared.prefix } : value
    const named = isSaveTarget(shown) ? shown : undefined
    if (facts !== undefined && (named === undefined || !facts.ready.includes(named.mount))) {
      const severity = facts.projectMount === undefined ? 'error' : named === undefined ? undefined : 'warning'
      if (severity !== undefined) ctx.rect(0, 0, 1, 1, { role: 'widgetProblem', severity })
    }
    if (shown === null) {
      compactRow(ctx, label, t('saveTargetWidget.default'), state, 'widget.edit', true, VALUE_FIRST)
      return
    }
    if (named !== undefined && (facts === undefined || facts.ready.includes(named.mount))) {
      compactRow(ctx, label, `${name(named.mount)}/${named.prefix}`, state, 'widget.edit', false, VALUE_FIRST)
      return
    }
    // A stored place this machine lacks shows as stored, in the warning colour: the fix is offered
    // in the open box, so the row does not suggest the save already goes elsewhere.
    if (named !== undefined) {
      const text = `${named.mount}/${named.prefix}`
      compactRow(ctx, label, text, state, 'widget.edit', false, { ...VALUE_FIRST, parts: [{ text, look: 'warning' }] })
      return
    }
    compactRow(ctx, label, `${projectMount}/${shown.prefix}`, state, 'widget.edit', false, {
      ...VALUE_FIRST,
      parts: [
        { text: projectMount, look: 'resolved' },
        { text: `/${shown.prefix}` },
      ],
    })
  },
  readout(value, spec) {
    const declared = isSaveTarget(spec.default) || isProjectDefaultTarget(spec.default) ? spec.default : undefined
    const shown = value === null && declared !== undefined ? { prefix: declared.prefix } : value
    return [shown === null ? t('saveTargetWidget.default')
      : `${isSaveTarget(shown) ? shown.mount : t('saveTargetWidget.projectDefault')}/${shown.prefix}`]
  },
}

/**
 * A video edit's summary: its stored trim and crop numbers when every one a
 * section names is present, and the section names alone as the shorter
 * form. Nothing is worked out from the source video, and fields this view
 * does not know are never shown.
 */
function videoEditForms(value: Json, spec: WidgetSpec): { readonly text: string; readonly shorter?: string; readonly empty?: true } {
  const edit = isJsonObject(value) ? value : {}
  if (edit.trim === undefined && edit.crop === undefined) return { text: 'No edits', empty: true }
  if (videoEditKind.validate(edit, spec).length > 0) return { text: t('widgetSummary.invalid') }
  const trim = isJsonObject(edit.trim) ? edit.trim : undefined
  const crop = isJsonObject(edit.crop) ? edit.crop : undefined
  const names = edit.trim === undefined ? t('widgetSummary.crop')
    : edit.crop === undefined ? t('widgetSummary.trim') : t('widgetSummary.trimAndCrop')
  const trimDetail = trim?.start_time !== undefined && trim.duration !== undefined
    ? t('widgetSummary.trimDetail', { start: String(trim.start_time), duration: String(trim.duration) })
    : undefined
  const cropDetail = crop?.x !== undefined && crop.y !== undefined && crop.width !== undefined && crop.height !== undefined
    ? t('widgetSummary.cropDetail', { x: String(crop.x), y: String(crop.y), width: String(crop.width), height: String(crop.height) })
    : undefined
  if (trimDetail === undefined && cropDetail === undefined) return { text: names }
  const parts = [
    edit.trim === undefined ? undefined : trimDetail ?? t('widgetSummary.trim'),
    edit.crop === undefined ? undefined : cropDetail ?? t('widgetSummary.crop'),
  ].filter((part) => part !== undefined)
  // A later part continues the sentence the first one starts.
  const text = parts.map((part, index) => index === 0 ? part : part.charAt(0).toLocaleLowerCase() + part.slice(1))
    .join('; ')
  return { text, shorter: names }
}

export const videoEditView: WidgetView<Json> = {
  ...makeCompactView<Json>('core.videoEdit', 'VIDEO_EDIT'),
  drawCompact(ctx, value, spec, state) {
    const forms = videoEditForms(value, spec)
    compactRow(
      ctx,
      (spec.options['display_name'] as string | undefined) ?? '',
      forms.text,
      state,
      'widget.edit',
      forms.empty === true,
      forms.shorter === undefined ? {} : { shorter: [forms.shorter] },
    )
  },
  readout: (value, spec) => [videoEditForms(value, spec).text],
}

const mediaPreviewRenderer = (
  id: string,
  mediaKind: NonNullable<PreviewRenderer['mediaKind']>,
  mimeFamily: string,
): PreviewRenderer => ({
  id,
  mediaKind,
  fallback: true,
  canRender: (channel) => channel.startsWith(`${mimeFamily}/`),
  drawCompact(ctx, frame) {
    ctx.rect(0, 0, 1, 1, { role: 'previewBackground' })
    ctx.text(0.5, 0.5, `${mediaKind} (${frame.channel})`, { role: 'previewFallback', align: 'center' })
  },
})

export const imagePreviewRenderer = mediaPreviewRenderer('core.image-preview', 'image', 'image')
export const videoPreviewRenderer = mediaPreviewRenderer('core.video-preview', 'video', 'video')
export const audioPreviewRenderer = mediaPreviewRenderer('core.audio-preview', 'audio', 'audio')
// model3d claims the model/* MIME family (model/gltf-binary and model/ply
// gaussian splats today); the host
// renders a poster still in-canvas and mounts an orbit viewport on demand.
export const model3dPreviewRenderer = mediaPreviewRenderer('core.model3d-preview', 'model3d', 'model')

// ---------------------------------------------------------------------------
// Registration (the only wiring; no private hooks)
// ---------------------------------------------------------------------------

export type WidgetRegistrationDoors = Pick<
  PackActivationApi,
  'widgetKind' | 'widgetView' | 'previewRenderer'
>

export const widgetRegistrationDoors = (registry: WidgetRegistry): WidgetRegistrationDoors => ({
  widgetKind: (_id, kind) => registry.registerKind(kind),
  widgetView: (_id, view) => registry.registerView(view),
  previewRenderer: (_id, renderer) => registry.registerPreviewRenderer(renderer),
})

export function registerCoreWidgets(doors: WidgetRegistrationDoors): void {
  for (const kind of [intKind, floatKind, stringKind, secretKind, booleanKind, comboKind, multiComboKind,
    listKind, colorKind, curveKind, compositorKind, assetKind, mountKind, load3dKind, videoEditKind, buttonKind, markdownKind, audioRecordKind, webcamKind, boundingBoxKind, imageCompareKind, videoFramesKind, painterKind, cameraAngleKind, saveTargetKind]) {
    doors.widgetKind(kind.type, kind as WidgetKind)
  }
  for (const view of [numberView, floatNumberView, floatSliderView, lineView, textView, toggleView, selectView,
    multiSelectView, listView, colorView, integerColorView, curveView, compositorView, assetView, secretView, mountView, load3dView, videoEditView, buttonView, markdownView, audioRecordView, webcamView, boundingBoxView, imageCompareView, videoFramesView, painterView, cameraAngleView, saveTargetView]) {
    doors.widgetView(view.id, view as WidgetView)
  }
  for (const renderer of [imagePreviewRenderer, videoPreviewRenderer, audioPreviewRenderer, model3dPreviewRenderer]) {
    doors.previewRenderer(renderer.id, renderer)
  }
}
