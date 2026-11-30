/**
 * widgetCommitError (WidgetEditor.tsx): the shared commit gate for widget
 * value writes. What must hold:
 * a value failing the kind's SHAPE schema is BLOCKED, never silently passed
 * through to schema-blind node.setValue; shape-valid values then face the
 * kind's semantic validate; kindless specs commit unchecked (raw JSON is
 * the documented escape hatch for unknown widget types).
 */

import { describe, expect, it } from 'vitest'
import type { Json, WidgetKind, WidgetSpec } from '@dinkster/core'
import { assetKind, intKind, listKind } from '@dinkster/widgets'
import { parseNumericCommit, parsePrimitiveListCommit, resolveTextCommit, resolveTypedNumber, stepTypedNumber, storedNumberNote, widgetCommitError } from '../src/widget-commit.js'
import '../src/locale.js'

const spec = (widgetType: string, options: Record<string, unknown> = {}): WidgetSpec => ({ widgetType, options })

it('admits source names only for explicitly selection-marked ASSET widgets', () => {
  const ordinary = spec('ASSET')
  expect(widgetCommitError(assetKind, 'pixel_space', ordinary)).toBe('Not a valid ASSET value.')
  expect(widgetCommitError(assetKind, 'pixel_space', { ...ordinary, selection: true })).toBeUndefined()
  expect(widgetCommitError(assetKind, { path: '/host/file' }, { ...ordinary, selection: true })).toBe('Not a valid ASSET value.')
})

describe('resolveTextCommit', () => {
  it('returns none when the editor did not change the open value', () => {
    expect(resolveTextCommit('abc', 'abc', 'abc')).toEqual({ kind: 'none' })
    expect(resolveTextCommit('abc', 'abc', 'remote abc')).toEqual({ kind: 'none' })
  })

  it('moves a local splice past a non-overlapping remote edit', () => {
    expect(resolveTextCommit('hello world', 'hello brave world', 'remote hello world')).toEqual({
      kind: 'splice',
      splice: { offset: 13, deleteCount: 0, insert: 'brave ' },
    })
  })

  it('uses text.splice overlap semantics', () => {
    expect(resolveTextCommit('abcdef', 'abXYef', 'abcZZef')).toEqual({
      kind: 'splice',
      splice: { offset: 2, deleteCount: 3, insert: 'XY' },
    })
  })

  it('returns none when the remote edit already consumed the local deletion', () => {
    expect(resolveTextCommit('abc', 'ac', 'ac')).toEqual({ kind: 'none' })
  })
})

describe('widgetCommitError', () => {
  it('commits exact primitive arrays without wrapping, flattening, or losing integer precision', () => {
    const integer: WidgetSpec = { widgetType: 'LIST', options: {}, element: spec('INT') }
    expect(parsePrimitiveListCommit('[-7,"18446744073709551615"]', integer)).toEqual({ ok: true, value: [-7, '18446744073709551615'] })
    for (const raw of ['7', '[[7]]', '[true]', '[1.5]', '[9007199254740993]', '["07"]']) {
      expect(parsePrimitiveListCommit(raw, integer).ok).toBe(false)
    }
    const floating: WidgetSpec = { widgetType: 'LIST', options: {}, element: spec('FLOAT', { round: false }) }
    expect(parsePrimitiveListCommit('[1.234567,-2.75]', floating)).toEqual({ ok: true, value: [1.234567, -2.75] })
    expect(parsePrimitiveListCommit('[1.234567,-2.75]', { ...floating, element: spec('FLOAT', { round: 0.1 }) })).toEqual({ ok: true, value: [1.2, -2.7] })
    expect(parsePrimitiveListCommit('["1.5"]', floating).ok).toBe(false)
    const strings: WidgetSpec = { widgetType: 'LIST', options: {}, element: spec('STRING') }
    expect(parsePrimitiveListCommit('["red","a,b","line\\nnext"]', strings)).toEqual({ ok: true, value: ['red', 'a,b', 'line\nnext'] })
    expect(widgetCommitError(listKind as WidgetKind, ['red', 'blue'], strings)).toBeUndefined()
    expect(widgetCommitError(listKind as WidgetKind, [['red']], strings)).toBeDefined()
  })

  it('parses safe and unsafe integer text without precision loss', () => {
    expect(parseNumericCommit('42', 'INT')).toEqual({ ok: true, value: 42 })
    expect(parseNumericCommit('18446744073709551615', 'INT')).toEqual({ ok: true, value: '18446744073709551615' })
    expect(parseNumericCommit('-9223372036854775808', 'INT')).toEqual({ ok: true, value: '-9223372036854775808' })
    expect(parseNumericCommit('18446744073709551616', 'INT')).toEqual({
      ok: false,
      error: 'Enter an exact integer from -9223372036854775808 to 18446744073709551615.',
    })
    for (const raw of ['01', '-0', '1e3', '1.5']) {
      expect(parseNumericCommit(raw, 'INT')).toEqual({
        ok: false,
        error: 'Enter an exact integer from -9223372036854775808 to 18446744073709551615.',
      })
    }
  })

  // ComfyUI_frontend 2dde8ae00c36b43e0ec84bc6f3a60caad5119303:
  // useFloatWidget.ts onFloatValueChange supplies these literal expectations.
  it('matches NumberWidget round and precision without treating step as round', () => {
    expect(parseNumericCommit('1.2346', 'FLOAT', 0.001)).toEqual({ ok: true, value: 1.235 })
    expect(parseNumericCommit('1.24', 'FLOAT', 0.25)).toEqual({ ok: true, value: 1.3 })
    expect(parseNumericCommit('1.24', 'FLOAT', 0.25, 2)).toEqual({ ok: true, value: 1.25 })
    expect(parseNumericCommit('1.375', 'FLOAT', 0.25, 2)).toEqual({ ok: true, value: 1.5 })
    expect(parseNumericCommit('-1.375', 'FLOAT', 0.25, 2)).toEqual({ ok: true, value: -1.25 })
    expect(parseNumericCommit('1.2346', 'FLOAT', 0.001, 0)).toEqual({ ok: true, value: 1 })
    expect(parseNumericCommit('1.2346', 'FLOAT', 0.001, 2)).toEqual({ ok: true, value: 1.24 })
    expect(parseNumericCommit('1.2346', 'FLOAT', false, 2)).toEqual({ ok: true, value: 1.2346 })
    expect(parseNumericCommit('123456789012345.6', 'FLOAT', 0.1)).toEqual({ ok: true, value: 123456789012345.6 })
    expect(parseNumericCommit('1.23456789e-20', 'FLOAT', 1e-22)).toEqual({ ok: true, value: 1.23e-20 })
    expect(parseNumericCommit(String(Number.MAX_VALUE), 'FLOAT', Number.MIN_VALUE)).toEqual({ ok: true, value: Number.MAX_VALUE })
    expect(parseNumericCommit('1.2346', 'FLOAT')).toEqual({ ok: true, value: 1.2346 })
    expect(parseNumericCommit('1.2346', 'FLOAT', false)).toEqual({ ok: true, value: 1.2346 })
  })

  it('blocks shape-invalid values instead of letting them fall through to node.setValue', () => {
    expect(widgetCommitError(intKind as WidgetKind, 'not a number', spec('INT'))).toBe('Not a valid INT value.')
    expect(widgetCommitError(intKind as WidgetKind, null, spec('INT'))).toBe('Not a valid INT value.')
  })

  it('accepts exact unsafe INT values and checks their declared decimal range', () => {
    const uint64 = spec('INT', { min: 0, max: '18446744073709551615' })
    expect(widgetCommitError(intKind as WidgetKind, '18446744073709551615', uint64)).toBeUndefined()
    expect(intKind.validate('18446744073709551615', uint64)).toEqual([])
    expect(intKind.validate('-9223372036854775808', uint64).map((diagnostic) => diagnostic.code)).toEqual(['widget.INT.belowMin'])
  })

  it('passes shape-valid values to the kind semantic validate and surfaces only error-grade diagnostics', () => {
    // intKind range diagnostics are warnings: they surface elsewhere, never block.
    expect(widgetCommitError(intKind as WidgetKind, 500, spec('INT', { max: 100 }))).toBeUndefined()
    expect(widgetCommitError(intKind as WidgetKind, 7, spec('INT'))).toBeUndefined()
    const strict: WidgetKind = {
      type: 'TEST',
      valueSchema: { version: 1, validate: (v: unknown): v is Json => typeof v === 'number' },
      defaultValue: () => 0,
      validate: (v) => ((v as number) > 100 ? [{ severity: 'error', origin: 'schema', code: 'test.tooBig', message: 'too big' }] : []),
      defaultView: () => 'core.number',
    }
    expect(widgetCommitError(strict, 500, spec('TEST'))).toBe('too big')
    expect(widgetCommitError(strict, 7, spec('TEST'))).toBeUndefined()
  })

  it('commits unchecked when no kind is registered (raw JSON escape hatch)', () => {
    expect(widgetCommitError(undefined, { anything: true }, spec('MYSTERY'))).toBeUndefined()
  })

})

describe('resolveTypedNumber', () => {
  const steps: WidgetSpec = { widgetType: 'INT', options: { min: 1, max: 10000 } }
  const width: WidgetSpec = { widgetType: 'INT', options: { min: 64, max: 4096, step: 64 } }
  const seed: WidgetSpec = { widgetType: 'INT', options: { min: 0, max: '18446744073709551615' } }
  const cfg: WidgetSpec = { widgetType: 'FLOAT', options: { min: 0, max: 100, step: 0.01 } }

  it('stores typed arithmetic and plain numbers, saying the result of arithmetic only', () => {
    expect(resolveTypedNumber('6*8', steps, 20)).toEqual({ kind: 'store', value: 48, result: '= 48' })
    expect(resolveTypedNumber('2**3', steps, 20)).toEqual({ kind: 'store', value: 8, result: '= 8' })
    expect(resolveTypedNumber(' 48 ', steps, 20)).toEqual({ kind: 'store', value: 48 })
    expect(resolveTypedNumber('1/3', cfg, 7)).toEqual({ kind: 'store', value: 1 / 3, result: `= ${1 / 3}` })
  })

  it('corrects a number past a limit or off a whole-number step instead of refusing it', () => {
    expect(resolveTypedNumber('20000', steps, 20)).toEqual({ kind: 'store', value: 10000, problem: 'Above 10000. Enter uses 10000.' })
    expect(resolveTypedNumber('6*8000', steps, 20)).toEqual({ kind: 'store', value: 10000, result: '= 48000', problem: 'Above 10000. Enter uses 10000.' })
    expect(resolveTypedNumber('0', steps, 20)).toEqual({ kind: 'store', value: 1, problem: 'Below 1. Enter uses 1.' })
    expect(resolveTypedNumber('10/4', steps, 20)).toEqual({ kind: 'store', value: 3, result: '= 2.5', problem: 'Whole numbers only. Enter uses 3.' })
    expect(resolveTypedNumber('300', width, 512)).toEqual({ kind: 'store', value: 320, problem: 'Not a multiple of 64. Enter uses 320.' })
    expect(resolveTypedNumber('330', width, 512)).toEqual({ kind: 'store', value: 320, problem: 'Not a multiple of 64. Enter uses 320.' })
    expect(resolveTypedNumber('150', cfg, 7)).toEqual({ kind: 'store', value: 100, problem: 'Above 100.00. Enter uses 100.00.' })
    expect(resolveTypedNumber('7.555', cfg, 7)).toEqual({ kind: 'store', value: 7.555 })
    // While a worked-out offset is not known, a whole number is not moved onto a step; limits still hold.
    const unknownOffset: WidgetSpec = { widgetType: 'INT', options: { min: 64, max: 4096, step: 64, offsetUnknown: true } }
    expect(resolveTypedNumber('330', unknownOffset, 512)).toEqual({ kind: 'store', value: 330 })
    expect(resolveTypedNumber('10', unknownOffset, 512)).toEqual({ kind: 'store', value: 64, problem: 'Below 64. Enter uses 64.' })
  })

  it('keeps 64-bit whole numbers exact', () => {
    expect(resolveTypedNumber('18446744073709551615', seed, 1)).toEqual({ kind: 'store', value: '18446744073709551615' })
    expect(resolveTypedNumber('18446744073709551616', seed, 1)).toEqual({
      kind: 'store', value: '18446744073709551615', result: '= 18446744073709551616', problem: 'Above 18446744073709551615. Enter uses 18446744073709551615.',
    })
  })

  it('keeps the stored value for text that is not a number, and refuses ^ as a power', () => {
    expect(resolveTypedNumber('abc', steps, 20)).toEqual({ kind: 'keep', problem: 'Not a number. Enter keeps 20.' })
    expect(resolveTypedNumber('', steps, 20)).toEqual({ kind: 'keep', problem: 'Not a number. Enter keeps 20.' })
    expect(resolveTypedNumber('steps/2', steps, 20)).toEqual({ kind: 'keep', problem: 'Not a number. Enter keeps 20.' })
    expect(resolveTypedNumber('2^3', steps, 20)).toEqual({ kind: 'keep', problem: 'Use ** for a power. Enter keeps 20.' })
  })

  it('notes a stored value past a limit or step that moved later, and steps from the limit', () => {
    expect(storedNumberNote(steps, 12000)).toBe('Above 10000. Kept until you change it.')
    expect(storedNumberNote(steps, 0)).toBe('Below 1. Kept until you change it.')
    expect(storedNumberNote(width, 300)).toBe('Not a multiple of 64. Kept until you change it.')
    expect(storedNumberNote(steps, 20)).toBeUndefined()
    expect(storedNumberNote(cfg, 7.555)).toBeUndefined()
    expect(stepTypedNumber('12000', steps, 12000, -1, false)).toBe('9999')
    expect(stepTypedNumber('12000', steps, 12000, 1, false)).toBe('10000')
  })

  it('stores a special value as typed, notes nothing for it, and counts the step from the offset', () => {
    const frames: WidgetSpec = { widgetType: 'INT', options: { min: 1, step: 4, special: [{ value: 0, label: 'off' }] } }
    expect(resolveTypedNumber('0', frames, 5)).toEqual({ kind: 'store', value: 0 })
    expect(resolveTypedNumber('-1', frames, 5)).toEqual({ kind: 'store', value: 1, problem: 'Below 1. Enter uses 1.' })
    expect(storedNumberNote(frames, 0)).toBeUndefined()
    const auto: WidgetSpec = { widgetType: 'FLOAT', options: { min: 0, max: 100, special: [{ value: -1, label: 'auto' }] } }
    expect(resolveTypedNumber('-1', auto, 7)).toEqual({ kind: 'store', value: -1 })
    expect(resolveTypedNumber('-1.5', auto, 7)).toEqual({ kind: 'store', value: 0, problem: 'Below 0.0. Enter uses 0.0.' })
    // Allowed values are 1, 5, 9, ...: 6 is nearer 5 than 9.
    const shifted: WidgetSpec = { widgetType: 'INT', options: { step: 4, offset: 1 } }
    expect(resolveTypedNumber('6', shifted, 5)).toEqual({ kind: 'store', value: 5, problem: 'Not a multiple of 4. Enter uses 5.' })
    // Counted from 0 the nearest is 0, below the limit, so the next value up is used.
    const lifted: WidgetSpec = { widgetType: 'INT', options: { min: 1, step: 4, offset: 0 } }
    expect(resolveTypedNumber('1', lifted, 4)).toEqual({ kind: 'store', value: 4, problem: 'Not a multiple of 4. Enter uses 4.' })
  })

  it('steps an open field from what Enter would store', () => {
    expect(stepTypedNumber('6*8', steps, 20, 1, false)).toBe('49')
    expect(stepTypedNumber('abc', steps, 20, 1, false)).toBe('21')
    expect(stepTypedNumber('20000', steps, 20, -1, false)).toBe('9999')
    expect(stepTypedNumber('20', steps, 20, 1, true)).toBe('30')
  })
})
