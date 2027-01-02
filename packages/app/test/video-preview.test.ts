import { describe, expect, it, vi } from 'vitest'
import { DinksterValuesClient, type RenditionInfo } from '@dinkster/client'
import { fetchPeekRendition } from '../src/peek-preview.js'
import { videoInspectionFor, videoTiming } from '../src/video-preview.js'

describe('video inspection contract', () => {
  it('offers retained video windows without a whole preview and retries only declared byte overflow', async () => {
    const calls: URL[] = []
    let denied = false
    const descriptor = { typeId: 'VIDEO', fingerprint: 'edited-result', meta: {
      effective: { duration: [121, 1], fps: [1, 1], frame_count: 121, frame_count_kind: 'exact' },
    } }
    const renditions = [{ kind: 'preview-window', version: 'pts-v1', mime: 'video/mp4', parameters: ['start_ms', 'duration_ms'] }]
    const values = new DinksterValuesClient({ baseUrl: 'http://owner', clientId: 'client', fetchFn: async input => {
      const url = new URL(input)
      if (!url.searchParams.has('rendition')) return Response.json({ available: true, descriptor, renditions })
      calls.push(url)
      if (denied || Number(url.searchParams.get('duration_ms')) > 200) return Response.json({ available: false,
        reason: 'rendition_unavailable', message: denied ? 'Source denied' : 'Too many bytes',
        ...(denied ? {} : { previewLimit: 'bytes' }),
      }, { status: 404 })
      return new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'video/mp4',
        'X-Dinkster-Type-Id': 'VIDEO', 'X-Dinkster-Fingerprint': descriptor.fingerprint,
        'X-Dinkster-Rendition': 'preview-window', 'X-Dinkster-Frame-Time': '120' } })
    } })
    const query = { jobId: 'job', nodeId: 'edited', outputId: 'video' }
    const peek = await values.peek(query)
    if (!peek.available) throw new Error(peek.error)
    const result = { bytes: new ArrayBuffer(0), mime: 'image/png', node: 'edited', output: 'video',
      video: { query, descriptor: peek.descriptor, renditions } }
    const candidates = [{ node: 'edited', output: 'video', mediaKind: 'video' }] as const
    const inspection = await videoInspectionFor(result, values, candidates)
    expect(inspection?.playback?.deferred).toBe(true)
    const native = await videoInspectionFor({ ...result,
      playback: { src: 'http://owner/playback', mime: 'video/mp4', nativeSeek: true, dispose() {} },
    }, values, candidates)
    expect(native?.playback?.deferred).toBe(false)
    const part = await inspection!.playback!.window!(new AbortController().signal, 120.5)
    expect(part.start).toBe(120)
    expect(calls.map(url => url.searchParams.get('duration_ms'))).toEqual(['500', '250', '125'])
    expect(calls.every(url => url.pathname === '/api/values' && url.searchParams.get('start_ms') === '120500'
      && url.searchParams.get('fingerprint') === descriptor.fingerprint && !url.searchParams.has('playback'))).toBe(true)
    part.dispose()
    denied = true
    const count = calls.length
    await expect(inspection!.playback!.window!(new AbortController().signal, 120.5)).rejects.toThrow('Source denied')
    expect(calls).toHaveLength(count + 1)
  })

  it('reads rational effective timing without inventing unknown frame rates', () => {
    expect(videoTiming({ effective: { duration: [7, 2], fps: [30000, 1001], frame_count: 105 } }))
      .toEqual({ duration: 3.5, fps: 30000 / 1001, frameCount: 105 })
    expect(videoTiming({ effective: { duration: [1, 0], fps: [-1, 2], frame_count: 1.5 } })).toEqual({})
    expect(videoTiming(undefined)).toEqual({})
    expect(videoTiming({ effective: { duration: null, fps: null, frame_count: null, frame_count_kind: null } })).toEqual({})
    expect(videoTiming({ effective: { duration: [1, 1], fps: [24, 1], frame_count: 24, frame_count_kind: 'estimated' } }))
      .toEqual({ duration: 1, fps: 24, frameCount: 24, frameCountKind: 'estimated' })
  })

  it('pages VIDEO outputs and honors selector capabilities, defaults, limits and versions', async () => {
    const calls: URL[] = []
    let frameInfo: RenditionInfo = { kind: 'frame', mime: 'image/png', version: 'frame-v2', parameters: ['frame'], defaults: { frame: '0' }, limits: { maxOutputFrames: 1 } }
    let thumbsInfo: RenditionInfo | undefined
    const values = new DinksterValuesClient({ baseUrl: 'http://owner', clientId: 'client', fetchFn: async (input) => {
      const url = new URL(String(input))
      calls.push(url)
      const kind = url.searchParams.get('rendition')
      if (kind !== null) return new Response(new TextEncoder().encode('0000ftyp'), {
        headers: { 'Content-Type': 'video/mp4', 'X-Dinkster-Rendition': kind, 'X-Dinkster-Fingerprint': 'video' },
      })
      const list = url.searchParams.get('outputId') === 'clips' && !url.searchParams.has('element')
      return new Response(JSON.stringify({ available: true,
        descriptor: list ? { typeId: 'list<VIDEO>', fingerprint: 'list', length: 2 }
          : { typeId: 'VIDEO', fingerprint: 'video', meta: { effective: { fps: [24, 1], frame_count: 24 } } },
        renditions: list ? [] : [{ kind: 'original', mime: 'video/mp4', default: true }, { kind: 'preview', mime: 'video/mp4' }, frameInfo, ...(thumbsInfo === undefined ? [] : [thumbsInfo])],
      }), { headers: { 'Content-Type': 'application/json' } })
    } })
    const rendition = vi.spyOn(values, 'rendition')
    const candidates = [{ node: 'r[2]/n', output: 'clips', mediaKind: 'video' }, { node: 'r[2]/n', output: 'other', mediaKind: 'video' }] as const
    const refresh = async () => (await videoInspectionFor(await fetchPeekRendition(values, 'job', candidates), values, candidates))!
    const inspection = await refresh()
    expect(inspection).toMatchObject({ count: 3, index: 0, fps: 24, frameCount: 24, canSelectFrame: true })
    const second = await inspection.select(1)
    expect(second.video?.query).toEqual({ jobId: 'job', nodeId: 'r[2]/n', outputId: 'clips', element: [1] })
    expect(second.inspection.index).toBe(1)
    await second.inspection.request('frame', { frame: 12 })
    expect(rendition).toHaveBeenLastCalledWith(second.video!.query, 'frame', { descriptor: second.video!.descriptor, frame: 12, rendererVersion: 'frame-v2' })
    expect(calls.at(-1)?.searchParams.get('frame')).toBe('12')
    expect(calls.at(-1)?.searchParams.get('element')).toBe('1')
    const third = await inspection.select(2)
    expect(third.video?.query.outputId).toBe('other')
    const count = calls.length
    expect(await third.inspection.request('thumbs', { thumbs: 8 })).toMatchObject({ available: false, reason: 'unadvertised-rendition' })
    expect(calls).toHaveLength(count)
    await expect(inspection.select(3)).rejects.toThrow('out of range')
    frameInfo = { kind: 'frame', mime: 'image/png' }
    thumbsInfo = { kind: 'thumbs', mime: 'image/png' }
    const legacy = await refresh()
    expect(legacy.canSelectFrame).toBe(false)
    expect(legacy.thumbnailCount).toBeUndefined()
    rendition.mockClear()
    expect(await legacy.request('frame', { frame: 0 })).toMatchObject({ available: false, reason: 'unadvertised-rendition' })
    expect(await legacy.request('thumbs', { thumbs: 8 })).toMatchObject({ available: false, reason: 'unadvertised-rendition' })
    expect(rendition).not.toHaveBeenCalled()
    thumbsInfo = { ...thumbsInfo, version: 'thumbs-v3', parameters: ['thumbs'], defaults: { thumbs: '9' }, limits: { maxCount: 3 } }
    const bounded = await refresh()
    expect(bounded.thumbnailCount).toBe(3)
    await bounded.request('thumbs', { thumbs: bounded.thumbnailCount! })
    expect(rendition).toHaveBeenLastCalledWith(expect.objectContaining({ element: [0] }), 'thumbs', {
      descriptor: { typeId: 'VIDEO', fingerprint: 'video', meta: { effective: { fps: [24, 1], frame_count: 24 } } },
      thumbs: 3, rendererVersion: 'thumbs-v3',
    })
    thumbsInfo = { ...thumbsInfo, defaults: { thumbs: 'not-a-count' } }
    expect((await refresh()).thumbnailCount).toBeUndefined()
    expect(calls.every((url) => url.hostname === 'owner' && url.searchParams.get('clientId') === 'client' &&
      url.searchParams.get('rendition') !== 'original' && !url.searchParams.has('rendererVersion') && !url.searchParams.has('batch'))).toBe(true)
  })

  it('steps and shows posters for every video of a list of lists, outer items first', async () => {
    const lengths: Record<string, number> = { '': 2, '0': 2, '1': 1 }
    const frames: string[] = []
    const values = new DinksterValuesClient({ baseUrl: 'http://owner', clientId: 'client', fetchFn: async (input) => {
      const url = new URL(String(input))
      const at = url.searchParams.getAll('element').join(',')
      if (url.searchParams.get('rendition') === 'frame') frames.push(at)
      if (url.searchParams.get('rendition') !== null) return new Response(new TextEncoder().encode('0000ftyp'), {
        headers: { 'Content-Type': url.searchParams.get('rendition') === 'frame' ? 'image/png' : 'video/mp4', 'X-Dinkster-Rendition': url.searchParams.get('rendition')!, 'X-Dinkster-Fingerprint': at },
      })
      const length = lengths[at]
      return new Response(JSON.stringify({ available: true,
        descriptor: length !== undefined ? { typeId: 'list<list<VIDEO>>', fingerprint: at, length }
          : { typeId: 'VIDEO', fingerprint: at, meta: { effective: { fps: [24, 1], frame_count: 24 } } },
        renditions: length !== undefined ? [] : [{ kind: 'preview', mime: 'video/mp4' }, { kind: 'frame', mime: 'image/png', parameters: ['frame'] }],
      }), { headers: { 'Content-Type': 'application/json' } })
    } })
    const candidates = [{ node: 'n', output: 'clips', mediaKind: 'video' }] as const
    const inspection = (await videoInspectionFor(await fetchPeekRendition(values, 'job', candidates), values, candidates))!
    expect(inspection.count).toBe(3)
    expect((await inspection.select(2)).video?.query.element).toEqual([1, 0])
    await inspection.poster!(0)
    await inspection.poster!(1)
    expect(frames.slice(-2)).toEqual(['0,0', '0,1'])
  })

})
