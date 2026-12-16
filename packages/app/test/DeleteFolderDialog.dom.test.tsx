import { render } from 'solid-js/web'
import { afterEach, expect, it, vi } from 'vitest'
import { RequestFailure, type FolderRemovalPreview } from '@dinkster/client'
import { setLocale } from '@dinkster/core'
import { DeleteFolderDialog } from '../src/DeleteFolderDialog.js'
import chinese from '../src/locales/zh.json'

let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  document.body.replaceChildren()
  setLocale('en')
  vi.unstubAllGlobals()
})

it('translates a retained refusal without another deletion and retries only recoverable failures', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  setLocale('en')
  const folder: FolderRemovalPreview = {
    id: 'outputs', name: 'Outputs', path: '/studio/outputs', writable: true, createdByProject: 'studio',
    usedBy: [], files: 3, bytes: 456, available: true,
  }
  let attempts = 0
  let inspections = 0
  let deleted = false
  const connection = {
    folderRemovals: async () => { inspections++; return { folders: [folder], revision: 7 } },
    api: { mounts: {
      deleteFolder: async () => {
        attempts++
        if (attempts === 1) throw new RequestFailure('DELETE', '/api/mounts/outputs', 503, 'private diagnostic')
        if (attempts === 2) return { removed: true, remainingFiles: 0 }
        throw new RequestFailure('DELETE', '/api/mounts/outputs', 403, 'this route requires mounts:write', undefined, 'capability-required')
      },
      forgetFolder: async () => { throw new Error('Unexpected tracking-only removal') },
    } },
  }
  const root = document.createElement('div')
  document.body.append(root)
  dispose = render(() => <DeleteFolderDialog folder={folder} name={folder.name} connection={connection}
    blocked={() => undefined} onDeleted={async () => { deleted = true }} onCancel={() => {}} />, root)
  const remove = () => [...root.querySelectorAll('button')].find((button) => button.textContent === 'Delete folder and files')!
  await vi.waitFor(() => expect(remove().disabled).toBe(false))
  remove().click()
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain('The engine reported an error.'))
  const detail = root.querySelector('.dinkster-message-detail')!
  expect(detail.textContent).toBe('DELETE /api/mounts/outputs failed: 503')
  expect(root.textContent).not.toContain('private diagnostic')
  setLocale('zh')
  expect(root.querySelector('[role="alert"]')?.textContent).toContain(chinese['request.reason.server'])
  expect(detail.textContent).toBe('DELETE /api/mounts/outputs failed: 503')
  expect(attempts).toBe(1)
  expect(inspections).toBe(1)
  setLocale('en')
  expect(remove().disabled).toBe(false)
  remove().click()
  await vi.waitFor(() => expect(deleted).toBe(true))
  expect(root.querySelector('[role="alert"]')).toBeNull()
  remove().click()
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain('You do not have access.'))
  expect(root.textContent).not.toContain('this route requires')
  expect(remove().disabled).toBe(true)
  remove().click()
  expect(attempts).toBe(3)
})
