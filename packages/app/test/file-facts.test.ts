import { expect, it } from 'vitest'
import { FileFacts } from '../src/file-facts.js'

const digest = `blake3:${'a'.repeat(64)}`

it('shares held decoded answers, remains unknown while loading and discards retired authority', async () => {
  let complete!: (answer: unknown) => void
  let started!: () => void
  let admitted = new Promise<void>((resolve) => { started = resolve })
  let reads = 0
  const provider = new FileFacts(async () => {
    reads += 1
    started()
    return new Promise((resolve) => { complete = resolve })
  })
  expect(provider.read(digest)).toBeUndefined()
  expect(reads).toBe(0)
  provider.reset(true)
  const first = provider.ensure(digest)
  const second = provider.ensure(digest)
  await admitted
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.retryUnknown()).toBe(true)
  complete({ digest, metadata: { facts: { width: 99 } } })
  await Promise.all([first, second])
  expect(provider.read(digest)).toBeUndefined()
  admitted = new Promise<void>((resolve) => { started = resolve })
  const current = provider.ensure(digest)
  await admitted
  complete({ digest, metadata: { facts: { frames: 7, fps: 25, duration: 0.28 },
    factsError: 'This video is stored turned 45 degrees; its width and height are unknown.' } })
  await current
  expect(provider.read(digest)).toEqual({ frames: 7, fps: 25, duration: 0.28 })
  expect(provider.read(digest)?.width).toBeUndefined()
  expect(provider.reason(digest)).toContain('45 degrees')
  expect(provider.retryUnknown()).toBe(false)
  await provider.ensure(digest)
  expect(reads).toBe(2)
  provider.reset(false)
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.reason(digest)).toBeUndefined()
  await provider.ensure(digest)
  expect(reads).toBe(2)
})

it('keeps unsupported facts unknown and records refusal or mismatched metadata without publishing numbers', async () => {
  let answer: unknown = { digest, metadata: { format: 'unknown' } }
  const provider = new FileFacts(async () => answer)
  provider.reset(true)
  await provider.ensure(digest)
  expect(provider.read(digest)?.width).toBeUndefined()
  expect(provider.reason(digest)).toBeUndefined()
  provider.reset()
  answer = { digest: `blake3:${'b'.repeat(64)}`, metadata: { facts: { width: 13 } } }
  await provider.ensure(digest)
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.reason(digest)).toContain('invalid file facts')
  provider.reset()
  answer = undefined
  await provider.ensure(digest)
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.reason(digest)).toContain('could not read this file')
  expect(provider.retryUnknown()).toBe(true)
  answer = { digest, metadata: { facts: { width: 127 } } }
  await provider.ensure(digest)
  expect(provider.read(digest)).toEqual({ width: 127 })
  expect(provider.reason(digest)).toBeUndefined()
})
