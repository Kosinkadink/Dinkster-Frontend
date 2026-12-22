import { coreCommandRegistry, DocumentStore, importLitegraph, parseDinksterSchema } from '@dinkster/core'
import { render } from 'solid-js/web'
import { afterEach, expect, it, vi } from 'vitest'
import type { AppState, Tab } from '../src/app-state.js'
import { openVideoFramesPicture, VideoFramesSpace } from '../src/InNodeVideoFrames.js'
import { assetAccess } from './fixtures/asset-access.js'

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('clears held video frames on denial and never paints a decode that finishes after revocation', async () => {
  const schema = parseDinksterSchema('FrameFixture', { body: [
    { kind: 'input', id: 'video', type: { kind: 'concrete', types: ['ASSET'] }, widget: { type: 'ASSET', accept: [], kind: 'media/video' } },
  ] }).schema!
  const ref = { digest: `blake3:${'a'.repeat(64)}`, mediaType: 'video/mp4', name: 'video.mp4', size: 1, virtualPath: 'video.mp4' }
  const store = new DocumentStore(importLitegraph({ nodes: [{ id: 1, type: schema.type, widgets_values: [ref] }], links: [] }, () => schema).document!, coreCommandRegistry())
  const connection = assetAccess()
  const access = vi.spyOn(connection.api.assets, 'access').mockResolvedValue(new Set([ref.digest]))
  const context = { clearRect: vi.fn(), drawImage: vi.fn() }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'src', 'set').mockImplementation(function (this: HTMLVideoElement) {
    Object.defineProperties(this, { videoWidth: { value: 640 }, videoHeight: { value: 360 } })
    queueMicrotask(() => this.dispatchEvent(new Event('loadeddata')))
  })
  vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'set').mockImplementation(function (this: HTMLVideoElement) {
    queueMicrotask(() => this.dispatchEvent(new Event('seeked')))
  })
  const bitmap = { width: 640, height: 360, close: vi.fn() }
  let finish!: (image: typeof bitmap) => void
  const decode = vi.fn(async () => bitmap)
  vi.stubGlobal('createImageBitmap', decode)
  const app = { registryForTab: () => ({ resolve: () => schema }), backendForTab: () => ({ protocol: 'dinkster', connection,
    fileFacts: { ensure: async () => {}, read: () => ({ width: 640, height: 360, fps: 30, frames: 60 }) } }) } as unknown as AppState
  const open = () => openVideoFramesPicture(app, { store } as unknown as Tab, { graphId: 'g0', instancePath: [], nodeId: 'n1',
    parts: { reads: { video: 'video' }, writes: {} }, edit: { kind: 'frames', start: 0, count: 2, pick: { kind: 'every-nth', nth: 1 }, fps: 0, width: 'source', height: 'source' },
  }, new AbortController().signal)
  const picture = await open()
  expect(picture).toBeTypeOf('object')
  const root = document.createElement('div'); document.body.append(root)
  const dispose = render(() => <VideoFramesSpace picture={picture} />, root)
  try {
    await vi.waitFor(() => expect(context.drawImage).toHaveBeenCalledOnce())
    connection.assetAuthority.refresh()
    await vi.waitFor(() => expect(access).toHaveBeenCalledOnce())
    expect(context.drawImage).toHaveBeenCalledOnce()
    const cleared = context.clearRect.mock.calls.length
    decode.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const late = typeof picture === 'object' ? picture?.frame(1) : undefined
    await vi.waitFor(() => expect(finish).toBeDefined())
    access.mockResolvedValue(new Set())
    connection.assetAuthority.refresh()
    await vi.waitFor(() => expect(root.textContent).toContain('The frame could not be shown.'))
    finish(bitmap)
    expect(await late).toBeUndefined()
    expect(context.clearRect.mock.calls.length).toBeGreaterThan(cleared)
    expect(context.drawImage).toHaveBeenCalledOnce()
    expect(bitmap.close).toHaveBeenCalledTimes(2)
  } finally { dispose() }
})
