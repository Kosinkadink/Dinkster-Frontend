import { expect, test } from 'vitest'
import {
  formatByteProgress,
  formatByteSize,
  parseByteSize,
} from '../src/index.js'

test('byte sizes use base 1024 with one decimal below 100 and whole numbers above', () => {
  for (const [bytes, label] of [
    [0, '0 B'],
    [1023, '1023 B'],
    [1024, '1 KB'],
    [1025, '1 KB'],
    [1048575, '1024 KB'],
    [1048576, '1 MB'],
    [1048577, '1 MB'],
    [1073741823, '1024 MB'],
    [1073741824, '1 GB'],
    [1073741825, '1 GB'],
    [1099511627775, '1024 GB'],
    [1099511627776, '1 TB'],
    [1099511627777, '1 TB'],
    [1536, '1.5 KB'],
    [12646, '12.3 KB'],
    [12647, '12.4 KB'],
    [2048, '2 KB'],
    [-1536, '-1.5 KB'],
    [99.4 * 1024, '99.4 KB'],
    [100 * 1024, '100 KB'],
    [100.4 * 1024, '100 KB'],
    [100.6 * 1024, '101 KB'],
    [319.5 * 1048576, '320 MB'],
    [335000000, '319 MB'],
    [123456789, '118 MB'],
    [-99.4 * 1024, '-99.4 KB'],
    [-100.6 * 1024, '-101 KB'],
  ] as const) {
    expect(formatByteSize(bytes)).toBe(label)
  }
})

test('byte progress keeps both numbers in the total unit and writes the suffix once', () => {
  for (const [received, total, expected] of [
    [10 * 1073741824, 25555055411, { received: '10', total: '23.8 GB' }],
    [1536, 1048576, { received: '0', total: '1 MB' }],
    [1572864, 1572864, { received: '1.5', total: '1.5 MB' }],
    [1023, 1023, { received: '1023', total: '1023 B' }],
    [1023, 1024, { received: '1', total: '1 KB' }],
    [1048575, 1048575, { received: '1024', total: '1024 KB' }],
    [1048575, 1048576, { received: '1', total: '1 MB' }],
    [1073741823, 1073741824, { received: '1', total: '1 GB' }],
    [1099511627775, 1099511627776, { received: '1', total: '1 TB' }],
    [0, 0, { received: '0', total: '0 B' }],
    [12646, 20480, { received: '12.3', total: '20 KB' }],
    [12647, 20480, { received: '12.4', total: '20 KB' }],
    [99.4 * 1024, 319.5 * 1024, { received: '99.4', total: '320 KB' }],
    [100.6 * 1024, 319.5 * 1024, { received: '101', total: '320 KB' }],
  ] as const) {
    expect(formatByteProgress(received, total)).toEqual(expected)
  }
})

test('editable sizes default to GB and accept only nonnegative safe byte counts', () => {
  expect(formatByteSize(10000000000, 'GB')).toBe('9.3 GB')
  expect(formatByteSize(4097, 'GB')).toBe('0 GB')
  expect(formatByteSize(129385889792, 'GB')).toBe('120.5 GB')
  for (const [input, bytes] of [
    ['0', 0],
    ['1.5', 1610612736],
    ['1.5GB', 1610612736],
    [' 1.5 gb ', 1610612736],
    ['.5 MB', 524288],
    ['1 KB', 1024],
    ['8G', 8589934592],
    ['4097 B', 4097],
    ['120.5 GB', 129385889792],
    ['1 TB', 1099511627776],
    ['1.6 B', 2],
    ['9007199254740991 B', 9007199254740991],
  ] as const)
    expect(parseByteSize(input)).toBe(bytes)
  for (const input of [
    '',
    ' ',
    '-1 GB',
    'NaN',
    'Infinity',
    '1e3',
    '1,5 GB',
    '1 GiB',
    '1 GB extra',
    '1.2.3 GB',
    '9007199254740992 B',
    '99999999999999999999 TB',
  ])
    expect(parseByteSize(input)).toBeUndefined()
})
