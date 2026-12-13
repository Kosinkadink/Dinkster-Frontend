import { describe, expect, it, vi } from 'vitest'
import type { ExecutionState } from '@dinkster/client'
import { executedImageInventory, executionThumbnail } from '../src/executed-image-inventory.js'
import type { PeekValues } from '../src/peek-preview.js'

const digest = (char: string): string => `blake3:${char.repeat(64)}`
const asset = (value: string, name: string) => ({
  typeId: 'ASSET',
  fingerprint: value,
  meta: { digest: value, mediaType: 'image/png', name },
})

const execution = (outputs: ExecutionState['outputs']): ExecutionState => ({
  ref: { connection: 'backend-b', prompt: 'run-7' },
  key: 'backend-b\u0000run-7',
  outputs,
  previews: {},
} as unknown as ExecutionState)

describe('executedImageInventory', () => {
  it('chooses a retained poster before its video, falls back to typed media, and leaves non-media absent', () => {
    const video = { nodeId: 'save', digest: digest('b'), name: 'saved.webm', mediaType: 'video/webm', size: 3, virtualPath: '' }
    const poster = { digest: digest('c'), name: 'poster.png', mediaType: 'image/png', size: 2, virtualPath: '' }
    const state = { ...execution({ node: { image: asset(digest('a'), 'typed.png') } }), artifacts: [{ ...video, preview: poster }] }
    expect(executionThumbnail(state)).toMatchObject(poster)
    expect(executionThumbnail({ ...state, artifacts: [video] })).toMatchObject(video)
    expect(executionThumbnail({ ...state, artifacts: [] })).toMatchObject({ digest: digest('a'), mediaType: 'image/png' })
    const typedVideo = { ...asset(digest('d'), 'typed.webm'), meta: { digest: digest('d'), mediaType: 'video/webm' } }
    const fromOutputs = { ...state, artifacts: [], outputs: { node: { files: { typeId: 'list<ASSET>', elements: [typedVideo] } } } }
    expect(executionThumbnail(fromOutputs)).toMatchObject({ digest: digest('d'), mediaType: 'video/webm' })
    expect(executedImageInventory(fromOutputs, { assetUrlForExecution: () => '' })).toEqual([])
    expect(executionThumbnail({ ...state, artifacts: [{ ...video, mediaType: 'audio/wav' }], outputs: {} })).toBeUndefined()
  })

  it('loads native batch images from their owning execution and preserves refusals', async () => {
    const outputs = { preview: { images: { typeId: 'IMAGE', fingerprint: 'batch', meta: { shape: [3, 8, 16, 4] } } } }
    const values: PeekValues = {
      peek: async () => ({ available: true, descriptor: outputs.preview.images, renditions: [
        { kind: 'png', mime: 'image/png', parameters: ['batch'], version: 'renderer-2' },
      ] }),
      rendition: async (query, kind, options) => ({
        available: true, mime: 'image/png', kind, fingerprint: 'batch',
        bytes: new TextEncoder().encode(JSON.stringify({ query, kind, batch: options?.batch, version: options?.rendererVersion })).buffer,
      }),
    }
    const images = executedImageInventory(execution(outputs), { values, assetUrlForExecution: () => '' })
    expect(images.map((image) => image.batchIndex)).toEqual([0, 1, 2])
    const result = await images[2]!.load!(new AbortController().signal)
    expect(result.available).toBe(true)
    if (result.available) expect(JSON.parse(new TextDecoder().decode(result.bytes))).toEqual({
      query: { jobId: 'run-7', nodeId: 'preview', outputId: 'images' }, kind: 'png', batch: 2, version: 'renderer-2',
    })
    const refused = executedImageInventory(execution(outputs), {
      values: { ...values, peek: async () => ({ available: false, status: 410, reason: 'evicted', error: 'Gone' }) },
      assetUrlForExecution: () => '',
    })
    expect(await refused[0]!.load!(new AbortController().signal)).toMatchObject({ available: false, reason: 'evicted' })
    const unsupported = executedImageInventory(execution(outputs), {
      values: { ...values, peek: async () => ({ available: true, descriptor: outputs.preview.images, renditions: [{ kind: 'png', mime: 'image/png' }] }) },
      assetUrlForExecution: () => '',
    })
    expect(await unsupported[1]!.load!(new AbortController().signal)).toMatchObject({ available: false, reason: 'no-rendition' })
  })

  it('loads every image in list order, including each batch, without losing its element address', async () => {
    const image = (count: number, width: number) => ({ typeId: 'IMAGE', fingerprint: `image-${width}`, meta: { shape: [count, 8, width, 3] } })
    const first = image(2, 16)
    const second = image(1, 9)
    const third = image(3, 24)
    const list = { typeId: 'list<IMAGE>', fingerprint: 'list', length: 3, elements: [first, second, third] }
    const values: PeekValues = {
      peek: async (query) => ({ available: true, descriptor: list.elements[query.element![0]!]!, renditions: [
        { kind: 'png', mime: 'image/png', parameters: ['batch'] },
      ] }),
      rendition: async (query, kind, options) => ({ available: true, mime: 'image/png', kind,
        fingerprint: options!.descriptor!.fingerprint,
        bytes: new TextEncoder().encode(`${query.element!.join('.')}:${options!.batch}`).buffer,
      }),
    }
    const images = executedImageInventory(execution({ preview: { images: list } }), { values, assetUrlForExecution: () => '' })
    const rendered = await Promise.all(images.map(async (item) => {
      const result = await item.load!(new AbortController().signal)
      if (!result.available) throw new Error(result.reason)
      return [new TextDecoder().decode(result.bytes), result.fingerprint]
    }))
    expect(rendered).toEqual([
      ['0:0', 'image-16'], ['0:1', 'image-16'], ['1:0', 'image-9'],
      ['2:0', 'image-24'], ['2:1', 'image-24'], ['2:2', 'image-24'],
    ])
    expect(new Set(images.map((item) => item.key)).size).toBe(6)
    expect(executedImageInventory(execution({ preview: { images: { ...list, length: 0, elements: [] } } }),
      { values, assetUrlForExecution: () => '' })).toEqual([])
  })

  it('keeps typed assets and saved images scoped to their original execution URL', () => {
    const state = { ...execution({ node: { image: asset(digest('a'), 'typed.png') } }),
      artifacts: [{ nodeId: 'save', digest: digest('b'), name: 'saved.webp', mediaType: 'image/webp', size: 3, virtualPath: '' }] }
    const images = executedImageInventory(state, {
      assetUrlForExecution: (ref, value) => `/assets/${ref.connection}/${ref.prompt}/${value}`,
    })
    for (const [index, char] of ['a', 'b'].entries()) {
      expect(images[index]).toMatchObject({
        url: `/assets/backend-b/run-7/${digest(char)}`,
        mediaType: index === 0 ? 'image/png' : 'image/webp',
      })
    }
  })

  it('orders runtime ids, native keys, and descriptor refs without provenance dedupe', () => {
    const a = digest('a')
    const b = digest('b')
    const assetUrl = vi.fn((_ref, value: string) => `own/assets/${value}`)
    const result = executedImageInventory(execution({
      z9: {
        zeta: { typeId: 'list<ASSET>', elements: [asset(b, 'b.png'), asset(a, 'a-again.png')] },
        alpha: { typeId: 'list<ASSET>', elements: [asset(a, 'a.png'), asset(a, 'a-copy.png')] },
      },
      a2: { images: { typeId: 'list<ASSET>', elements: [asset(b, 'second.png'), asset(a, 'first.png')] } },
    }), { assetUrlForExecution: assetUrl })

    expect(result.map((item) => [item.runtimeId, item.outputId, item.name, item.digest, item.mediaType])).toEqual([
      ['a2', 'images', 'second.png', b, 'image/png'],
      ['a2', 'images', 'first.png', a, 'image/png'],
      ['z9', 'alpha', 'a.png', a, 'image/png'],
      ['z9', 'alpha', 'a-copy.png', a, 'image/png'],
      ['z9', 'zeta', 'b.png', b, 'image/png'],
      ['z9', 'zeta', 'a-again.png', a, 'image/png'],
    ])
    expect(result[1]).toMatchObject({ descriptorIndex: 1 })
    expect(result.map((item) => item.url)).toEqual([
      `own/assets/${b}`, `own/assets/${a}`,
      `own/assets/${a}`, `own/assets/${a}`, `own/assets/${b}`, `own/assets/${a}`,
    ])
    expect(assetUrl).toHaveBeenCalledWith(expect.objectContaining({ connection: 'backend-b' }), a)
  })

  it('filters to the supplied occurrence runtime ids and ignores malformed/non-image values', () => {
    const result = executedImageInventory(execution({
      a: { images: [{ filename: '' }, {}] },
      b: { image: asset(digest('b'), 'b.png') },
      c: { file: { ...asset(digest('c'), 'c.json'), meta: { digest: digest('c'), mediaType: 'application/json' } } },
    }), {
      runtimeIds: ['b', 'c'],
      assetUrlForExecution: (_ref, value) => `asset/${value}`,
    })
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({ runtimeId: 'b', outputId: 'image', name: 'b.png' })
  })

  it('includes saved files beside tensor renditions without repeating typed assets or other nodes', () => {
    const saved = { nodeId: 'save', digest: digest('a'), name: 'saved.png', size: 7,
      mediaType: 'image/png', virtualPath: 'mounts/renders/saved.png' }
    const state = { ...execution({ save: { images: { typeId: 'IMAGE', meta: { shape: [1, 8, 16, 3] } } } }),
      artifacts: [saved, { ...saved, nodeId: 'other' }, { ...saved, mediaType: 'audio/wav', digest: digest('b') },
        { ...saved, name: 'original.exr', mediaType: 'image/x-exr', digest: digest('c'), size: 2 ** 30 + 1,
          preview: { digest: digest('d'), name: 'preview.png', size: 128, mediaType: 'image/png', virtualPath: 'previews/preview.png' } }] }
    const options = { runtimeIds: ['save'], assetUrlForExecution: (_ref: unknown, value: string) => `asset/${value}` }
    const result = executedImageInventory(state, options)
    expect(result).toEqual([expect.objectContaining({ kind: 'artifact', runtimeId: 'save',
      digest: digest('a'), virtualPath: 'mounts/renders/saved.png', url: `asset/${digest('a')}` })])
    const typed = { ...state, outputs: { save: { assets: asset(digest('a'), 'saved.png') } } }
    expect(executedImageInventory(typed, options)).toHaveLength(1)
  })

})
