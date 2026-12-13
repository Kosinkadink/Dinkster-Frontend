import { render } from 'solid-js/web'
import { Compass } from 'lucide-solid'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LibraryProject, LibraryRecord } from '@dinkster/client'
import { createSignal } from '@dinkster/core'
import { ProjectImportDialog } from '../src/ProjectImportDialog.js'

const kind = { title: 'Add blueprints', icon: Compass, label: 'blueprint', searchLabel: 'Search blueprints', emptyLabel: (project: string) => `No saved blueprints in ${project}` }
const project = (id: string, lastOpenedAt: string): LibraryProject => ({ id, name: id, lastOpenedAt, created: '2026-01-01', revision: 1, deleted: false })
const record = (id: string): LibraryRecord => ({ id, scope: 'local', project: 'Recent', name: id, digest: `sha256:${'a'.repeat(64)}`, mediaType: 'application/x-dinkster-workflow+json', labels: ['blueprint'], created: 1, modified: 1, revision: 1 })

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([new DOMRect(20, 20, 100, 24)] as unknown as DOMRectList)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 20, 100, 24))
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(600)
})
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks() })

it('browses other projects and keeps a refused row retryable until its copy completes', async () => {
  const root = document.createElement('div')
  document.body.append(root)
  let finish!: () => void
  let attempt = 0
  let failRead = true
  let failProjects = true
  let projectsUnavailable = false
  let held: Promise<void> | undefined
  let releaseRecords!: () => void
  const firstRecords = new Promise<void>((resolve) => { releaseRecords = resolve })
  const principalGeneration = createSignal(0)
  const connection = {
    principalGeneration,
    listProjects: async (cursor) => {
      await held
      if (projectsUnavailable) throw new Error('Project discovery unavailable')
      if (failProjects) { failProjects = false; throw new Error('Read refused') }
      return cursor === undefined
        ? { items: [project('Current', '2026-11-30'), project('Older', '2026-11-20')], cursor: 'next' }
        : { items: [project('Recent', '2026-11-29'), { ...project('Deleted', '2026-11-30'), deleted: true }], cursor: null }
    },
    listLibrary: async ({ project: id, query, cursor }) => {
      const principal = principalGeneration.get()
      await held
      if (failRead) { await firstRecords; failRead = false; throw new Error('Read refused') }
      return { records: principal !== 0 || id !== 'Recent' || query !== '' ? [] : [record(cursor ? 'Second tools' : 'First tools')], ...(principal === 0 && id === 'Recent' && !query && !cursor ? { cursor: 'next' } : {}) }
    },
  } satisfies Parameters<typeof ProjectImportDialog>[0]['connection']
  const mount = () => render(() => <ProjectImportDialog project="Current" kind={kind} connection={connection} onCopy={async () => {
    if (++attempt === 1) throw new Error('Refused')
    await new Promise<void>((resolve) => { finish = resolve })
  }} />, root)
  let dispose = mount()
  const add = () => root.querySelector<HTMLButtonElement>('.dinkster-row button')!
  try {
    await vi.waitFor(() => expect(root.textContent).toContain('Could not load projects'))
    expect(root.querySelector('[role="combobox"]')).toBeNull()
    expect(root.querySelector('input[type="search"]')).toBeNull()
    ;[...root.querySelectorAll('button')].find((button) => button.textContent === 'Try again')!.click()
    await vi.waitFor(() => expect(root.querySelector('[role="combobox"]')?.textContent).toContain('Recent'))
    expect(root.querySelector('input[type="search"]')).not.toBeNull()
    expect(root.textContent).not.toContain('No saved blueprints')
    releaseRecords()
    await vi.waitFor(() => expect(root.textContent).toContain('Could not read this project'))
    expect(root.querySelector('[role="combobox"]')?.textContent).toContain('Recent')
    expect(root.querySelector('input[type="search"]')).not.toBeNull()
    ;[...root.querySelectorAll('button')].find((button) => button.textContent === 'Try again')!.click()
    await vi.waitFor(() => expect(root.textContent).toContain('Second tools'))
    expect(root.querySelector('[role="combobox"]')?.textContent).toContain('Recent')
    add().click()
    await vi.waitFor(() => expect(root.textContent).toContain('Could not add this item'))
    expect(add().disabled).toBe(false)
    add().click()
    expect(add().getAttribute('aria-disabled')).toBe('true')
    expect(root.textContent).not.toContain('Could not add this item')
    finish()
    await vi.waitFor(() => expect(root.querySelector('.dinkster-row')?.textContent).toContain('Added'))
    expect(root.querySelector('.dinkster-row')?.querySelector('button')).toBeNull()
    projectsUnavailable = true
    const input = root.querySelector<HTMLInputElement>('input')!
    input.value = 'Not found'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => expect(root.textContent).toContain('No saved blueprints in Recent'))
    root.querySelector<HTMLButtonElement>('[role="combobox"]')!.click()
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(options.map((item) => item.textContent)).toEqual(['Recent', 'Older'])
    options[1]!.click()
    await vi.waitFor(() => expect(root.textContent).toContain('No saved blueprints in Older'))
    expect(input.value).toBe('')
    let release!: () => void
    held = new Promise<void>((resolve) => { release = resolve })
    root.querySelector<HTMLButtonElement>('[role="combobox"]')!.click()
    document.querySelector<HTMLElement>('[role="option"]')!.click()
    expect(root.textContent).toContain('Second tools')
    expect(root.textContent).not.toContain('No saved blueprints in Older')
    expect(root.querySelector('input')).toBe(input)
    const second = [...root.querySelectorAll('.dinkster-row')].find((row) => row.textContent?.includes('Second tools'))
    release()
    held = undefined
    await vi.waitFor(() => expect(root.querySelector('[aria-busy="true"]')).toBeNull())
    expect([...root.querySelectorAll('.dinkster-row')].find((row) => row.textContent?.includes('Second tools'))).toBe(second)
    projectsUnavailable = false
    dispose()
    held = new Promise<void>((resolve) => { release = resolve })
    dispose = mount()
    expect(root.textContent).toContain('Second tools')
    expect(root.textContent).not.toContain('Loading')
    principalGeneration.set(1)
    expect(root.textContent).not.toContain('Second tools')
    expect(root.querySelector('[role="combobox"]')).toBeNull()
    release()
    held = undefined
    await vi.waitFor(() => expect(root.textContent).toContain('No saved blueprints in Recent'))
    expect(root.textContent).not.toContain('Second tools')
  } finally { dispose() }
})
