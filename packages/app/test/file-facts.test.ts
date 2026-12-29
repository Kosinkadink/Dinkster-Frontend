import { expect, it } from 'vitest'
import { FileFacts } from '../src/file-facts.js'
import english from '../src/locales/en.json'
import { asConnectionId, registerCatalog } from '@dinkster/core'
import { DinksterConnection } from '@dinkster/client'

registerCatalog('en', english)

const digest = `blake3:${'a'.repeat(64)}`

it('isolates same-origin project facts and retires snapshots and late reads with the principal', async () => {
  const connection = (project: string) => new DinksterConnection({
    id: asConnectionId('native'), baseUrl: 'http://engine', clientId: 'editor', project,
  })
  const owner = connection('studio')
  const answer = { digest, metadata: { facts: { width: 91 } } }
  let finish!: (value: unknown) => void
  let start!: () => void
  const started = new Promise<void>(resolve => { start = resolve })
  const facts = new FileFacts(async key => {
    if (key === digest) return answer
    start()
    return new Promise(resolve => { finish = resolve })
  }, owner)
  facts.setActive(true)
  await facts.ensure(digest)
  const snapshot = facts.snapshot()
  expect(snapshot(digest)?.width).toBe(91)
  const other = new FileFacts(async () => undefined, connection('other'))
  other.setActive(true)
  expect(other.displayRead(digest)).toBeUndefined()
  const second = `blake3:${'b'.repeat(64)}`
  const read = facts.ensure(second)
  await started
  owner.disconnect()
  finish({ ...answer, digest: second })
  await read
  expect(snapshot(digest)).toBeUndefined()
  expect(facts.displayRead(second)).toBeUndefined()
})

it('shares exact video demand without blocking the picture or giving execution a header count', async () => {
  const modes: boolean[] = []
  let finish!: (answer: unknown) => void
  const provider = new FileFacts(async (digest, _signal, preview) => {
    modes.push(preview)
    if (preview) return { digest, metadata: { previewOnly: true, facts: { width: 1920, fps: 30, duration: 1500 } } }
    return new Promise(resolve => { finish = resolve })
  })
  provider.setActive(true)
  const first = provider.ensure(digest, 'video')
  const second = provider.ensure(digest, 'video')
  await provider.videoPreview(digest)
  await expect(provider.videoPreview(digest)).resolves.toMatchObject({ width: 1920 })
  expect(provider.snapshot()(digest)).toBeUndefined()
  expect(provider.isReading(digest)).toBe(true)
  expect(provider.failure(digest)).toBeUndefined()
  expect(modes).toEqual([true, false])
  finish({ digest, metadata: { facts: { width: 1920, frames: 44997 } } })
  await Promise.all([first, second])
  expect(provider.snapshot()(digest)?.frames).toBe(44997)
  expect((await provider.videoPreview(digest))?.frames).toBe(44997)
  expect(modes).toEqual([true, false])
})

it('keeps display facts through unanswered checks without restoring superseded execution permission', async () => {
  let reads = 0
  const provider = new FileFacts(async (digest) => {
    reads += 1
    return { digest, metadata: { facts: { width: 37 } } }
  })
  provider.setActive(true)
  await provider.ensure(digest)
  let finish!: (digests: readonly string[]) => void
  const old = provider.recheckAvailability(() => new Promise((resolve) => { finish = resolve }))
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.snapshot()(digest)).toBeUndefined()
  expect(provider.displayRead(digest)?.width).toBe(37)
  await provider.recheckAvailability(async () => [])
  finish([digest])
  await old
  expect(provider.read(digest)).toBeUndefined()
  await provider.retryAvailable(async () => { throw new Error('Engine is starting') })
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.displayRead(digest)?.width).toBe(37)
  await provider.ensure(digest)
  expect(reads).toBe(1)
  await provider.retryAvailable(async () => [digest])
  expect(provider.read(digest)?.width).toBe(37)
  expect(reads).toBe(1)
  const revoked = provider.recheckAvailability(() => new Promise((resolve) => { finish = resolve }))
  provider.reset(false)
  finish([digest])
  await revoked
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.displayRead(digest)).toBeUndefined()
})

it.each(['connection', 'authority'])('shares held answers and discards pending reads after a %s change', async (change) => {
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
  expect(provider.isReading(digest)).toBe(true)
  expect(provider.retryUnknown()).toBe(false)
  if (change === 'connection') {
    provider.setActive(false)
    provider.setActive(true)
  } else provider.reset()
  complete({ digest, metadata: { facts: { width: 99 } } })
  await Promise.all([first, second])
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.displayRead(digest)).toBeUndefined()
  expect(provider.isReading(digest)).toBe(false)
  admitted = new Promise<void>((resolve) => { started = resolve })
  const current = provider.ensure(digest)
  await admitted
  complete({ digest, metadata: { facts: { frames: 7, fps: 25, duration: 0.28 },
    factsError: 'Video dimensions are unavailable.', factsErrorCode: 'unsupported_rotation', factsErrorParams: { degrees: 45 } } })
  await current
  expect(provider.read(digest)).toEqual({ frames: 7, fps: 25, duration: 0.28 })
  expect(provider.isReading(digest)).toBe(false)
  expect(provider.read(digest)?.width).toBeUndefined()
  expect(provider.reason(digest)).toBe(english['request.fileRotationUnsupported'].replace('{degrees}', '45'))
  expect(provider.retryUnknown()).toBe(false)
  await provider.ensure(digest)
  expect(reads).toBe(2)
  provider.setActive(false)
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.snapshot()(digest)).toBeUndefined()
  expect(provider.displayRead(digest)?.frames).toBe(7)
  await provider.ensure(digest)
  provider.setActive(true)
  await provider.ensure(digest)
  expect(provider.read(digest)).toEqual({ frames: 7, fps: 25, duration: 0.28 })
  expect(reads).toBe(2)
  provider.reset(false, true)
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.snapshot()(digest)).toBeUndefined()
  expect(provider.displayRead(digest)).toEqual({ frames: 7, fps: 25, duration: 0.28 })
  expect(provider.displayRead(`blake3:${'b'.repeat(64)}`)).toBeUndefined()
  provider.reset(true, true)
  admitted = new Promise<void>((resolve) => { started = resolve })
  const refreshed = provider.ensure(digest)
  await admitted
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.displayRead(digest)?.frames).toBe(7)
  complete({ digest, metadata: { facts: { frames: 0 } } })
  await refreshed
  expect(provider.read(digest)).toEqual({ frames: 0 })
  expect(provider.displayRead(digest)).toEqual({ frames: 0 })
  provider.reset(false)
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.displayRead(digest)).toBeUndefined()
  expect(provider.reason(digest)).toBeUndefined()
  await provider.ensure(digest)
  expect(reads).toBe(3)
})

it('keeps unsupported facts unknown and records refusal or mismatched metadata without publishing numbers', async () => {
  let answer: unknown = { digest, metadata: { format: 'unknown' } }
  let metadataReads = 0
  const provider = new FileFacts(async () => { metadataReads++; return answer })
  provider.reset(true)
  await provider.ensure(digest)
  expect(provider.read(digest)?.width).toBeUndefined()
  expect(provider.reason(digest)).toBeUndefined()
  for (const detail of ['Changed English codec detail.', 'Unrelated technical reason.', '']) {
    provider.reset()
    answer = { digest, metadata: { facts: { frames: 7 }, factsError: detail,
      factsErrorCode: 'unsupported_rotation', factsErrorParams: { degrees: -37.5 } } }
    await provider.ensure(digest)
    expect(provider.read(digest)).toEqual({ frames: 7 })
    expect(provider.reason(digest)).toBe(english['request.fileRotationUnsupported'].replace('{degrees}', '-37.5'))
  }
  const oldDetail = 'This video is stored turned 45 degrees. Only quarter turns are supported, so its width and height are unknown.'
  for (const fields of [
    {},
    { factsErrorCode: 'future_code', factsErrorParams: { degrees: 45 } },
    { factsErrorCode: 'unsupported_rotation', factsErrorParams: { degrees: '45' } },
    { factsErrorCode: 'unsupported_rotation', factsErrorParams: { degrees: Infinity } },
  ]) {
    provider.reset()
    answer = { digest, metadata: { facts: { frames: 7 }, factsError: oldDetail, ...fields } }
    await provider.ensure(digest)
    expect(provider.read(digest)).toEqual({ frames: 7 })
    expect(provider.reason(digest)).toBe(english['request.fileFactsFailed'])
  }
  provider.reset()
  answer = { digest: `blake3:${'b'.repeat(64)}`, metadata: { facts: { width: 13 } } }
  await provider.ensure(digest)
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.reason(digest)).toBe(english['request.fileReadFailed'])
  provider.reset()
  answer = undefined
  await provider.ensure(digest)
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.reason(digest)).toBe(english['request.fileReadFailed'])
  const failedReads = metadataReads
  let availabilityChecks = 0
  for (let progress = 0; progress < 10; progress++) {
    await provider.retryAvailable(async () => { availabilityChecks++; return [digest] })
    await provider.ensure(digest)
  }
  expect(availabilityChecks).toBe(1)
  expect(metadataReads).toBe(failedReads + 1)
  answer = { digest, metadata: { facts: { width: 127 } } }
  await provider.recheckAvailability(async () => [digest])
  await provider.ensure(digest)
  expect(provider.read(digest)).toEqual({ width: 127 })
  expect(provider.reason(digest)).toBeUndefined()
})

it('retries one failed file without losing other facts or duplicating an in-flight read', async () => {
  const other = `blake3:${'b'.repeat(64)}`
  let complete!: (answer: unknown) => void
  let started!: () => void
  const admitted = new Promise<void>((resolve) => { started = resolve })
  let failed = false
  const provider = new FileFacts(async (key) => {
    if (key === other) return { digest: other, metadata: { facts: { frames: 19 } } }
    if (!failed) { failed = true; throw new Error('File could not be read.') }
    started()
    return new Promise((resolve) => { complete = resolve })
  })
  provider.reset(true)
  await Promise.all([provider.ensure(digest), provider.ensure(other)])
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.reason(digest)).toBe(english['request.fileReadFailed'])
  expect(provider.isReading(digest)).toBe(false)
  const observed: boolean[] = []
  const unsubscribe = provider.generation.subscribe(() => observed.push(provider.isReading(digest)))
  const retry = provider.retry(digest)
  const concurrent = provider.retry(digest)
  expect(concurrent).toBe(retry)
  await admitted
  expect(provider.isReading(digest)).toBe(true)
  expect(provider.read(digest)).toBeUndefined()
  expect(provider.reason(digest)).toBeUndefined()
  expect(provider.read(other)).toEqual({ frames: 19 })
  expect(provider.retryUnknown()).toBe(false)
  complete({ digest, metadata: { facts: { frames: 0 } } })
  await retry
  expect(provider.isReading(digest)).toBe(false)
  expect(provider.read(digest)).toEqual({ frames: 0 })
  expect(provider.reason(digest)).toBeUndefined()
  expect(observed).toEqual([true, false])
  unsubscribe()
  provider.reset(false)
  await provider.retry(digest)
  expect(provider.isReading(digest)).toBe(false)
  expect(provider.read(digest)).toBeUndefined()
})

it('keeps missing metadata answers through progress and retries only newly available files in the same scope', async () => {
  const other = `blake3:${'b'.repeat(64)}`
  const known = `blake3:${'c'.repeat(64)}`
  const available = new Set([known])
  const reads = new Map<string, number>()
  const provider = new FileFacts(async (key) => {
    reads.set(key, (reads.get(key) ?? 0) + 1)
    if (!available.has(key)) throw new Error('asset not held here')
    return { digest: key, metadata: { facts: { width: key === known ? 91 : 127 } } }
  })
  provider.reset(true)
  const ensureAll = () => Promise.all([digest, other, known].map((key) => provider.ensure(key)))
  await ensureAll()
  const generation = provider.generation.get()
  await provider.retryAvailable(async () => [])
  await provider.retryAvailable(async () => { throw new Error('Engine restarting') })
  await ensureAll()
  expect(provider.generation.get()).toBe(generation)
  expect(provider.reason(digest)).toBe(english['request.fileReadFailed'])
  expect([...reads.values()]).toEqual([1, 1, 1])
  available.add(digest)
  let firstAnswer!: (digests: readonly string[]) => void
  let checks = 0
  const check = async (): Promise<readonly string[]> => {
    checks += 1
    if (checks === 1) return new Promise((resolve) => { firstAnswer = resolve })
    return [digest, known]
  }
  const overlapping = provider.retryAvailable(check)
  await provider.retryAvailable(check)
  firstAnswer([])
  await overlapping
  await ensureAll()
  expect(provider.read(digest)).toEqual({ width: 127 })
  expect(provider.read(known)).toEqual({ width: 91 })
  expect(provider.reason(other)).toBe(english['request.fileReadFailed'])
  expect([...reads.values()]).toEqual([2, 1, 1])

  let finish!: (digests: readonly string[]) => void
  let requestSignal!: AbortSignal
  const pending = provider.retryAvailable(async (_, signal) => {
    requestSignal = signal
    return new Promise((resolve) => { finish = resolve })
  })
  let redundantChecks = 0
  await provider.retryAvailable(async () => { redundantChecks += 1; return [other] })
  expect(redundantChecks).toBe(0)
  provider.reset(true)
  await provider.ensure(other)
  expect(requestSignal.aborted).toBe(true)
  finish([other])
  await pending
  await provider.ensure(other)
  expect(reads.get(other)).toBe(2)
  expect(provider.reason(other)).toBe(english['request.fileReadFailed'])
})
