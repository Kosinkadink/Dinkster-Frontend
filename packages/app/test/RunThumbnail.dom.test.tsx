import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { expect, it, vi } from 'vitest'
import type { ExecutionState } from '@dinkster/client'
import { ExecutionSquare, RunThumbnail } from '../src/RunThumbnail.js'

it('keeps a pending batch picture across run updates but releases it on a values client change', () => {
  const execution = {
    key: 'run', ref: { prompt: 'run' }, status: 'completed', artifacts: [],
    outputs: { preview: { images: { typeId: 'IMAGE', meta: { shape: [3, 8, 16, 4] } } } },
  } as unknown as ExecutionState
  const [job, update] = createSignal(execution)
  const peek = vi.fn(() => new Promise<never>(() => {}))
  const [values, replace] = createSignal({ peek, rendition: vi.fn() })
  const dispose = render(() => <ExecutionSquare execution={job()} values={values()} assetUrl={() => ''} />, document.createElement('div'))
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
  const dispose = render(() => <RunThumbnail url={url()} mediaType="image/png" />, root)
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
