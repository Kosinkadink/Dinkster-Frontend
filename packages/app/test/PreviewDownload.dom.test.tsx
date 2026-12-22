import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'solid-js/web'
import { openSavedFile, PreviewDownload } from '../src/PreviewDownload.js'
import { RequestFailure } from '@dinkster/client'

it('closes a saved-file tab on access revocation and never navigates a late revoked read', async () => {
  const tab = () => ({ closed: false, opener: null, location: { href: '' }, close() { this.closed = true } })
  const shown = tab()
  const pending = tab()
  vi.spyOn(window, 'open').mockReturnValueOnce(shown as unknown as Window).mockReturnValueOnce(pending as unknown as Window)
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:saved')
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const access = new AbortController()
  try {
    await openSavedFile('#', 'text/plain', async () => new Blob(['saved']), access.signal)
    expect(shown.location.href).toBe('blob:saved')
    access.abort()
    expect(shown.closed).toBe(true)
    expect(revoke).toHaveBeenCalledWith('blob:saved')
    let finish!: (blob: Blob) => void
    const next = new AbortController()
    const read = openSavedFile('#', 'text/plain', () => new Promise(resolve => { finish = resolve }), next.signal)
    next.abort()
    finish(new Blob(['stale']))
    await read
    expect(pending.closed).toBe(true)
    expect(pending.location.href).toBe('')
    expect(create).toHaveBeenCalledTimes(1)
  } finally { access.abort(); vi.restoreAllMocks() }
})

describe('explicit recorded download', () => {
  let root: HTMLDivElement
  let dispose: () => void
  let load: ReturnType<typeof vi.fn<(signal: AbortSignal) => Promise<Blob>>>
  let downloads: HTMLAnchorElement[]
  const flush = async () => { await Promise.resolve(); await Promise.resolve() }
  const click = () => root.querySelector('a')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  beforeEach(() => {
    root = document.createElement('div'); document.body.append(root)
    downloads = []
    load = vi.fn(async () => new Blob(['recorded bytes']))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:download')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this) })
    dispose = render(() => <PreviewDownload class="" label="Download output"
      download={{ src: 'https://remote.test/audio', name: 'recording.wav', load }} />, root)
  })
  afterEach(() => { dispose(); root.remove(); vi.restoreAllMocks() })
  it('waits for a click, saves owned bytes with the filename, and releases the URL', async () => {
    expect(load).not.toHaveBeenCalled()
    click(); await flush()
    expect(load).toHaveBeenCalledOnce()
    const anchor = downloads[0]!
    expect(anchor.href).toBe('blob:download')
    expect(anchor.download).toBe('recording.wav')
    dispose()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:download')
  })
  it.each(['saved', 'closed'] as const)('saves owned bytes through Desktop without a browser download: %s', async (status) => {
    const previous = window.dinksterDesktop
    const saveFile = vi.fn(async (_bytes: Uint8Array, _name: string) => status === 'saved'
      ? { status, name: 'renamed.wav' } : { status })
    window.dinksterDesktop = { fileCapabilities: async () => ({ nativeFolderChoice: true, reveal: true }), chooseDirectory: async () => undefined, saveFile }
    try {
      click()
      await vi.waitFor(() => expect(saveFile).toHaveBeenCalledOnce())
      expect(new TextDecoder().decode(saveFile.mock.calls[0]![0])).toBe('recorded bytes')
      expect(saveFile.mock.calls[0]![1]).toBe('recording.wav')
      expect(URL.createObjectURL).not.toHaveBeenCalled()
      expect(downloads).toEqual([])
      expect(root.querySelector('[role="alert"]')).toBeNull()
    } finally {
      if (previous) window.dinksterDesktop = previous
      else delete window.dinksterDesktop
    }
  })

  it('refuses late completion after unmount and cancels the request', async () => {
    let finish!: (blob: Blob) => void
    load.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    click()
    const signal = load.mock.calls[0]![0]
    dispose()
    expect(signal.aborted).toBe(true)
    finish(new Blob(['late'])); await flush()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled()
  })
  it('shows a failed press at its button without navigating and permits an explicit retry', async () => {
    const anchor = root.querySelector('a')!
    vi.spyOn(anchor, 'getClientRects').mockReturnValue([new DOMRect(20, 20, 100, 24)] as unknown as DOMRectList)
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 20, 100, 24))
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(800)
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(600)
    load.mockRejectedValueOnce(new RequestFailure('GET', '/api/assets/recorded', 404))
    click(); await flush()
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('The download could not be completed.')
    expect(root.querySelector('a')).toBe(anchor)
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled()
    click(); await flush()
    expect(load).toHaveBeenCalledTimes(2)
    expect(root.querySelector('[role="alert"]')).toBeNull()
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce()
  })
})
