import { render } from 'solid-js/web'
import { createSignal } from 'solid-js'
import { afterEach, expect, it, vi } from 'vitest'
import { RequestFailure, type AssetSelectionOption } from '@dinkster/client'
import { AssetSelectionEditor } from '../src/editors/AssetSelectionEditor.js'
import { subscribeFailureDetails } from '../src/request-failure.js'

afterEach(() => document.body.replaceChildren())

it('stages exact names, searches, cancels, and commits only currently granted options', async () => {
  let options: readonly AssetSelectionOption[] = [
    { name: 'vendor/vae.safetensors', shape: 'file' }, { name: 'taesd', shape: 'pair' },
    { name: 'pixel_space', shape: 'literal' },
  ]
  const connection = { listAssetSelections: vi.fn(async () => options) }
  const commit = vi.fn()
  const close = vi.fn()
  const root = document.createElement('div')
  document.body.append(root)
  const unmount = render(() => <AssetSelectionEditor connection={connection} kind="model/vae"
    initial="pixel_space" commit={commit} close={close} />, root)
  await vi.waitFor(() => expect(root.querySelector('[data-entry="pixel_space"]')).not.toBeNull())
  expect(root.textContent).toContain('This option opens no file.')
  const search = root.querySelector<HTMLInputElement>('input[type="search"]')!
  search.value = 'taesd'
  search.dispatchEvent(new Event('input', { bubbles: true }))
  await vi.waitFor(() => {
    expect(root.querySelector('[data-entry="taesd"]')).not.toBeNull()
    expect(root.querySelector('[data-entry="vendor/vae.safetensors"]')).toBeNull()
    expect(root.querySelector('[data-entry="pixel_space"]')).toBeNull()
  })
  root.querySelector<HTMLElement>('[data-entry="taesd"]')!.click()
  expect(root.textContent).toContain('Both files are resolved together inside one granted root.')
  expect(commit).not.toHaveBeenCalled()
  const button = (text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent === text)!
  button('Cancel').click()
  expect(close).toHaveBeenCalledOnce()
  expect(commit).not.toHaveBeenCalled()
  button('Use selection').click()
  expect(commit).toHaveBeenLastCalledWith('taesd')
  options = []
  button('Refresh').click()
  await vi.waitFor(() => expect(root.textContent).toContain('not currently available'))
  expect(button('Use selection').disabled).toBe(true)
  expect(root.querySelector('input[type="file"]')).toBeNull()
  unmount()
})

it('selects a directory row rather than navigating or inventing a file descriptor', async () => {
  const commit = vi.fn()
  const root = document.createElement('div')
  document.body.append(root)
  const unmount = render(() => <AssetSelectionEditor kind="directory/dataset" initial={undefined}
    connection={{ listAssetSelections: async () => [{ name: 'training/set-a', shape: 'directory' }] }}
    commit={commit} close={() => {}} />, root)
  await vi.waitFor(() => expect(root.querySelector('[data-entry="training/set-a"]')).not.toBeNull())
  root.querySelector<HTMLElement>('[data-entry="training/set-a"]')!.click()
  expect(root.textContent).toContain('Read-only directory selection inside a granted root.')
  const apply = [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Use selection')!
  apply.click()
  expect(commit).toHaveBeenCalledWith('training/set-a')
  unmount()
})

it('disables stale picks during refresh, reports errors, and aborts superseded and closed requests', async () => {
  const details: string[] = []
  const unsubscribe = subscribeFailureDetails(detail => details.push(detail))
  const [project, setProject] = createSignal('studio')
  const requests: { signal: AbortSignal; resolve: (options: readonly AssetSelectionOption[]) => void; reject: (error: Error) => void }[] = []
  const connection = { listAssetSelections: vi.fn((_kind: string, signal?: AbortSignal) =>
    new Promise<readonly AssetSelectionOption[]>((resolve, reject) => { requests.push({ signal: signal!, resolve, reject }) })) }
  const commit = vi.fn()
  const root = document.createElement('div')
  document.body.append(root)
  const unmount = render(() => <AssetSelectionEditor connection={connection} kind="model/vae"
    project={project()} initial="pixel_space" commit={commit} close={() => {}} />, root)
  const button = (text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent === text)!
  expect(button('Use selection').disabled).toBe(true)
  expect(root.querySelector('input[type="search"]')?.closest('[inert]')).toBe(root.querySelector('[aria-label="Source options"]'))
  expect(root.querySelector('[data-testid="collection-mode"]')?.closest('[inert]')).toBe(root.querySelector('[aria-label="Source options"]'))
  await vi.waitFor(() => expect(root.querySelector('[aria-label="Source options"]')?.textContent).toContain('Reading'))
  expect(root.querySelector('[aria-label="Selection"]')?.textContent).toContain('Reading')
  expect(root.textContent).not.toContain('not currently available')
  requests[0]!.resolve([{ name: 'pixel_space', shape: 'literal' }])
  await vi.waitFor(() => expect(button('Use selection').disabled).toBe(false))
  const search = root.querySelector<HTMLInputElement>('input[type="search"]')!
  search.value = 'pixel'
  search.dispatchEvent(new Event('input', { bubbles: true }))
  await vi.waitFor(() => expect(root.querySelector('[data-entry="pixel_space"]')).not.toBeNull())
  const row = root.querySelector('[data-entry="pixel_space"]')
  button('Refresh').click()
  expect(requests[0]!.signal.aborted).toBe(true)
  expect(root.textContent).toContain('This option opens no file.')
  expect(root.querySelector('[data-entry="pixel_space"]')).toBe(row)
  expect(root.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe('pixel')
  expect(button('Use selection').disabled).toBe(true)
  button('Use selection').click()
  expect(commit).not.toHaveBeenCalled()
  button('Refresh').click()
  expect(requests[1]!.signal.aborted).toBe(true)
  requests[1]!.resolve([{ name: 'pixel_space', shape: 'literal' }])
  requests[2]!.resolve([])
  await vi.waitFor(() => expect(root.textContent).toContain('not currently available'))
  expect(button('Use selection').disabled).toBe(true)
  button('Refresh').click()
  requests[3]!.resolve([{ name: 'pixel_space', shape: 'pair' }])
  await vi.waitFor(() => expect(root.textContent).toContain('Both files are resolved together'))
  setProject('another-project')
  expect(root.textContent).not.toContain('Both files are resolved together')
  expect(root.textContent).not.toContain('not currently available')
  expect(root.querySelector('[data-entry="pixel_space"]')).toBeNull()
  expect(root.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe('')
  expect(button('Use selection').disabled).toBe(true)
  requests[4]!.reject(new RequestFailure('GET', '/api/assets/selections', 503, 'selection service unavailable'))
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toBe('Could not load assets. Retry'))
  expect(root.textContent).not.toContain('selection service unavailable')
  expect(button('Use selection')).toBeUndefined()
  expect(root.querySelector('[data-entry="pixel_space"]')).toBeNull()
  expect(commit).not.toHaveBeenCalled()
  expect(button('Refresh')).toBeUndefined()
  expect(root.querySelector('.asset-editor-body')).toBeNull()
  button('Retry').click()
  requests[5]!.reject(new DOMException('Unexpected abort', 'AbortError'))
  await vi.waitFor(() => expect(details.join(' ')).toContain('Unexpected abort'))
  button('Retry').click()
  unmount()
  expect(requests[6]!.signal.aborted).toBe(true)
  requests[6]!.reject(requests[6]!.signal.reason)
  await new Promise(resolve => setTimeout(resolve, 0))
  unsubscribe()
  expect(details).toEqual(['Could not load assets. Unexpected abort'])
})
