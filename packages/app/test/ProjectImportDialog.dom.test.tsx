import { render } from 'solid-js/web'
import { Compass } from 'lucide-solid'
import { afterEach, expect, it, vi } from 'vitest'
import type { LibraryProject, LibraryRecord } from '@dinkster/client'
import { ProjectImportDialog } from '../src/ProjectImportDialog.js'

const kind = { title: 'Add blueprints', icon: Compass, label: 'blueprint', searchLabel: 'Search blueprints', emptyLabel: (project: string) => `No saved blueprints in ${project}` }
const project = (id: string, lastOpenedAt: string): LibraryProject => ({ id, name: id, lastOpenedAt, created: '2026-01-01', revision: 1, deleted: false })
const record = (id: string): LibraryRecord => ({ id, scope: 'local', project: 'Recent', name: id, digest: `sha256:${'a'.repeat(64)}`, mediaType: 'application/x-dinkster-workflow+json', labels: ['blueprint'], created: 1, modified: 1, revision: 1 })

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks() })

it('browses other projects and keeps a refused row retryable until its copy completes', async () => {
  const root = document.createElement('div')
  document.body.append(root)
  let finish!: () => void
  let attempt = 0
  let failRead = true
  let failProjects = true
  const dispose = render(() => <ProjectImportDialog project="Current" kind={kind} connection={{
    listProjects: async (cursor) => {
      if (failProjects) { failProjects = false; throw new Error('Read refused') }
      return cursor === undefined
        ? { items: [project('Current', '2026-11-30'), project('Older', '2026-11-20')], cursor: 'next' }
        : { items: [project('Recent', '2026-11-29'), { ...project('Deleted', '2026-11-30'), deleted: true }], cursor: null }
    },
    listLibrary: async ({ project: id, query, cursor }) => {
      if (failRead) { failRead = false; throw new Error('Read refused') }
      return { records: id !== 'Recent' || query !== '' ? [] : [record(cursor ? 'Second tools' : 'First tools')], ...(id === 'Recent' && !query && !cursor ? { cursor: 'next' } : {}) }
    },
  }} onCopy={async () => {
    if (++attempt === 1) throw new Error('Refused')
    await new Promise<void>((resolve) => { finish = resolve })
  }} />, root)
  const add = () => root.querySelector<HTMLButtonElement>('.dinkster-row button')!
  try {
    await vi.waitFor(() => expect(root.textContent).toContain('Could not load projects'))
    expect(root.querySelector('[role="combobox"]')).toBeNull()
    expect(root.querySelector('input[type="search"]')).toBeNull()
    ;[...root.querySelectorAll('button')].find((button) => button.textContent === 'Try again')!.click()
    await vi.waitFor(() => expect(root.textContent).toContain('Could not read this project'))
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
  } finally { dispose() }
})
