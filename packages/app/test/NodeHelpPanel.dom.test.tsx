// @vitest-environment happy-dom

import { resolveObjectURL } from 'node:buffer'
import { createSignal } from '@dinkster/core'
import { createSignal as createSolidSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '../src/app-state.js'
import { NodeHelpPanel } from '../src/help/NodeHelpPanel.js'
import { VideoPlaybackMemory } from '../src/video-preview.js'
import '../src/locale.js'

const digest = (character: string): string => `sha256:${character.repeat(64)}`
const descriptor = {
  pack: 'demo-pack',
  kind: 'node' as const,
  id: 'demo.add',
  defaultLocale: 'en',
  locales: {
    en: {
      title: 'Add values', summary: 'Adds two values.', schemaVersion: 1, digest: digest('1'),
      assets: {
        'assets/demo.mp4': { digest: digest('2'), mediaType: 'video/mp4' },
        'assets/missing.png': { digest: digest('4'), mediaType: 'image/png' },
        'assets/sized.png': { digest: digest('4'), mediaType: 'image/png', width: 320, height: 80 },
      },
    },
    'zh-hans': {
      title: 'Add values zh', summary: 'Summary zh', digest: digest('3'), assets: {},
    },
  },
}

let dispose: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('NodeHelpPanel', () => {

  it('loads and renders the exact descriptor page and digest assets', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
      Object.defineProperty(this, 'paused', { configurable: true, value: false })
      this.dispatchEvent(new Event('play'))
    })
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
      Object.defineProperty(this, 'paused', { configurable: true, value: true })
      this.dispatchEvent(new Event('pause'))
    })
    const videos: HTMLVideoElement[] = []
    const createElement = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((name, options) => {
      const element = createElement(name, options)
      if (name === 'video') videos.push(element as HTMLVideoElement)
      return element
    })
    const request = createSignal({ backendId: 'local' as never, pack: 'demo-pack', nodeType: 'demo.add' })
    const [locale, setLocale] = createSolidSignal('en')
    const listDocs = vi.fn(async () => ({ docs: [descriptor] }))
    let answerPage!: (page: string) => void
    let answerVideo!: (blob: Blob) => void
    let failImage!: (reason: Error) => void
    const page = new Promise<string>((resolve) => { answerPage = resolve })
    const video = new Promise<Blob>((resolve) => { answerVideo = resolve })
    const image = new Promise<Blob>((_, reject) => { failImage = reject })
    const fetchDocsPage = vi.fn(() => page)
    const connection = {
      listDocs,
      fetchDocsPage,
      fetchDocsAsset: vi.fn((_pack: string, assetDigest: string) => assetDigest === digest('4') ? image : video),
    }
    const registry = createSignal({ resolve: () => ({ ext: { dinkster: { version: 2 } } }) })
    const app = {
      nodeHelpRequest: request,
      videoPlayback: new VideoPlaybackMemory(),
      backendFor: () => ({ protocol: 'dinkster', connection, registry }),
    } as unknown as AppState
    const host = document.createElement('div')
    document.body.append(host)
    dispose = render(() => <NodeHelpPanel app={app} locale={locale()} />, host)

    await vi.waitFor(() => expect(host.querySelector('h1')?.textContent).toBe('Add values'))
    expect(listDocs).toHaveBeenCalledWith({ kind: 'node', pack: 'demo-pack', id: 'demo.add', limit: 1 })
    expect(fetchDocsPage).toHaveBeenCalledWith('demo-pack', digest('1'))
    expect(host.textContent).toContain('Adds two values.')
    expect(host.textContent).toContain('Loading help...')
    const heading = host.querySelector('h1')
    answerPage('# Usage\n\n![Declared size](assets/sized.png)\n\nKnown instructions before video.\n\n```dinkster-media\nasset = "assets/demo.mp4"\ncaption = "A short demo"\n```\n\n![Missing example](assets/missing.png)\n\nKnown trailing instructions.')
    await vi.waitFor(() => expect(host.querySelector('.dinkster-markdown h1')?.textContent).toBe('Usage'))
    expect(host.querySelector('h1')).toBe(heading)
    expect(host.textContent).toContain('Known instructions before video.')
    expect(host.textContent).not.toContain('Known trailing instructions.')
    expect(host.textContent).toContain('Loading media...')
    expect(host.querySelector('video')).toBeNull()
    answerVideo(new Blob(['demo'], { type: 'video/mp4' }))
    await vi.waitFor(() => expect(videos).toHaveLength(1))
    expect(host.querySelector('video')).toBeNull()
    Object.defineProperties(videos[0]!, { videoWidth: { value: 640 }, videoHeight: { value: 360 } })
    videos[0]!.dispatchEvent(new Event('loadedmetadata'))
    expect(host.querySelector('video')).toBeNull()
    expect(host.textContent).not.toContain('Known trailing instructions.')
    videos[0]!.dispatchEvent(new Event('loadeddata'))
    await vi.waitFor(() => expect(host.querySelector('video')).not.toBeNull())
    expect(host.textContent).toContain('Loading media...')
    expect(host.textContent).not.toContain('Known trailing instructions.')
    const mediaUrl = host.querySelector('video')?.getAttribute('src')
    expect(mediaUrl).toMatch(/^blob:/)
    expect(await resolveObjectURL(mediaUrl!)?.text()).toBe('demo')
    expect(host.querySelector('.node-help-warning')).not.toBeNull()
    failImage(new Error('Media unavailable'))
    await vi.waitFor(() => expect(host.textContent).toContain('Could not load media'))
    expect(host.querySelector('video')?.getAttribute('src')).toBe(mediaUrl)
    expect(host.textContent).toContain('Known trailing instructions.')

    const playingVideo = host.querySelector('video')!
    Object.defineProperty(playingVideo, 'duration', { configurable: true, value: 40 })
    playingVideo.dispatchEvent(new Event('loadedmetadata'))
    playingVideo.currentTime = 18.5
    playingVideo.dispatchEvent(new Event('timeupdate'))
    const click = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click()
    click('Play video')
    click('Loop video')
    click('Volume')
    const volume = host.querySelector<HTMLElement>('[role="slider"][aria-label="Volume"]')!
    volume.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    for (let index = 0; index < 37; index++) volume.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    click('Mute')
    setLocale('zh-Hans-CN')
    await vi.waitFor(() => expect(host.querySelector('h1')?.textContent).toBe('Add values zh'))
    expect(fetchDocsPage).toHaveBeenLastCalledWith('demo-pack', digest('3'))
    expect(resolveObjectURL(mediaUrl!)).toBeUndefined()

    const videoCount = videos.length
    setLocale('fr-CA')
    await vi.waitFor(() => expect(host.querySelector('.node-help-fallback')?.textContent).toBe('Shown in English (no fr-CA translation).'))
    await vi.waitFor(() => expect(videos.length).toBeGreaterThan(videoCount))
    const dimensionsVideo = videos.at(-1)!
    Object.defineProperties(dimensionsVideo, { videoWidth: { value: 640 }, videoHeight: { value: 360 } })
    dimensionsVideo.dispatchEvent(new Event('loadeddata'))
    await vi.waitFor(() => expect(host.querySelector('video')).not.toBeNull())
    const returnedVideo = host.querySelector('video')!
    expect(returnedVideo.getAttribute('src')).not.toBe(mediaUrl)
    Object.defineProperty(returnedVideo, 'duration', { configurable: true, value: 40 })
    returnedVideo.dispatchEvent(new Event('loadedmetadata'))
    expect(returnedVideo.currentTime).toBe(18.5)
    expect(returnedVideo.paused).toBe(false)
    expect(returnedVideo.loop).toBe(true)
    expect(returnedVideo.muted).toBe(true)
    click('Volume')
    click('Unmute')
    expect(returnedVideo.volume).toBeCloseTo(0.37)
  })
})
