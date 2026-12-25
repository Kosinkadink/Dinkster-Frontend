import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { expect, it, vi } from 'vitest'
import type { DinksterConnection, ExecutionState } from '@dinkster/client'
import { createSignal as coreSignal } from '@dinkster/core'
import { ProductImage } from '@dinkster/ui'
import { ExecutionSquare } from '../src/RunThumbnail.js'
import { assetAccess } from './fixtures/asset-access.js'

it('holds a saved thumbnail across access refreshes and rejects a revoked late load', async () => {
  const digest = `blake3:${'a'.repeat(64)}`
  const grant = assetAccess().assetAuthority.observe(digest).get()!
  const access = coreSignal<typeof grant | undefined>(grant)
  let finish!: (blob: Blob) => void
  const blob = vi.fn(() => new Promise<Blob>((resolve) => { finish = resolve }))
  const connection = {
    principalGeneration: coreSignal(0),
    assetAuthority: { observe: () => access },
    assetUrl: () => '/alias.png',
    fetchAssetBlob: blob,
  } as unknown as DinksterConnection
  const execution = {
    key: 'run', ref: { prompt: 'run' }, status: 'completed', outputs: {}, nodes: {},
    artifacts: [{ nodeId: 'save', digest, mediaType: 'image/png' }],
  } as unknown as ExecutionState
  const root = document.createElement('div')
  const dispose = render(() => <ExecutionSquare execution={execution} values={undefined} connection={connection} />, root)
  try {
    expect(blob).toHaveBeenCalledTimes(1)
    finish(new Blob(['picture'], { type: 'image/png' }))
    await vi.waitFor(() => expect(root.querySelector('img')).not.toBeNull())
    const picture = root.querySelector('img')!
    access.set({ ...grant })
    expect(blob).toHaveBeenCalledTimes(1)
    expect(root.querySelector('img')).toBe(picture)
    grant.controller.abort()
    access.set(undefined)
    expect(root.querySelector('img')).toBeNull()
    const replacement = assetAccess().assetAuthority.observe(digest).get()!
    access.set(replacement)
    expect(blob).toHaveBeenCalledTimes(2)
    replacement.controller.abort()
    access.set(undefined)
    finish(new Blob(['stale'], { type: 'image/png' }))
    await Promise.resolve()
    await Promise.resolve()
    expect(root.querySelector('img')).toBeNull()
  } finally { dispose() }
})

it('keeps a pending batch picture across run updates but releases it on a values client change', () => {
  const execution = {
    key: 'run', ref: { prompt: 'run' }, status: 'completed', artifacts: [],
    outputs: { preview: { images: { typeId: 'IMAGE', meta: { shape: [3, 8, 16, 4] } } } },
  } as unknown as ExecutionState
  const [job, update] = createSignal(execution)
  const peek = vi.fn(() => new Promise<never>(() => {}))
  const [values, replace] = createSignal({ peek, rendition: vi.fn() })
  const dispose = render(() => <ExecutionSquare execution={job()} values={values()} connection={undefined} />, document.createElement('div'))
  try {
    update({ ...execution, artifactsHydrated: true })
    expect(peek).toHaveBeenCalledTimes(1)
    replace({ peek, rendition: vi.fn() })
    expect(peek).toHaveBeenCalledTimes(2)
  } finally {
    dispose()
  }
})

it('keeps an unavailable picture accessible without tile text and loads a replacement source', async () => {
  const root = document.createElement('div')
  const [url, setUrl] = createSignal('/missing.png')
  const dispose = render(() => <ProductImage place="run" src={url()} alt="" />, root)
  try {
    root.querySelector('img')!.dispatchEvent(new Event('error'))
    const unavailable = root.querySelector('[role="img"]')!
    expect(unavailable.getAttribute('aria-label')).toBe('Image unavailable')
    expect(unavailable.textContent).toBe('')
    setUrl('/present.png')
    await Promise.resolve()
    const image = root.querySelector('img')!
    expect(image.getAttribute('src')).toBe('/present.png')
    image.dispatchEvent(new Event('load'))
    expect(root.querySelector('[aria-label="Image unavailable"]')).toBeNull()
  } finally {
    dispose()
  }
})
