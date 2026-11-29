// @vitest-environment happy-dom

import { render } from 'solid-js/web'
import { afterEach, expect, it, vi } from 'vitest'
import {
  ProductFolderDialog,
  ProductFolderError,
  type ProductFolderSource,
} from '@dinkster/ui'

let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})
const settle = async () => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (node) => node.textContent === name,
  )!
const field = (name: string) =>
  document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!
const key = (element: HTMLElement, value: string) =>
  element.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: value,
      bubbles: true,
      cancelable: true,
    }),
  )
const enter = async (name: string, value: string) => {
  const input = field(name)
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  key(input, 'Enter')
  await settle()
}

it('navigates folders and typed paths, retains the shown folder on failure, and chooses the created folder', async () => {
  const directories = new Map([
    ['/home/user', ['projects', 'models']],
    ['/home/user/projects', []],
    ['/home/user/models', []],
    ['/disk', ['renders']],
    ['/disk/renders', []],
  ])
  const source: ProductFolderSource = {
    async open(path, nearest) {
      if (path === '/private') throw new ProductFolderError('cannot-open')
      while (!directories.has(path)) {
        if (!nearest || path.lastIndexOf('/') <= 0)
          throw new ProductFolderError('not-found')
        path = path.slice(0, path.lastIndexOf('/'))
      }
      return {
        path,
        parent: path.slice(0, path.lastIndexOf('/')) || '/',
        folders: directories
          .get(path)!
          .map((name) => ({ name, path: `${path}/${name}` })),
      }
    },
    async create(parent, name) {
      if (name === 'denied') throw new Error('Cannot create')
      directories.set(`${parent}/${name}`, [])
      return this.open(`${parent}/${name}`, false)
    },
  }
  let chosen: string | undefined
  dispose = render(
    () => (
      <ProductFolderDialog
        places={[
          { path: '/home/user', label: 'Home' },
          { path: '/disk', label: 'Disk' },
        ]}
        initialPath="/home/user/missing/child"
        source={source}
        onChoose={(path) => {
          chosen = path
        }}
        onDismiss={() => undefined}
      />
    ),
    document.body,
  )
  await settle()
  expect(field('Folder path').value).toBe('/home/user')
  button('projects').click()
  await settle()
  expect(field('Folder path').value).toBe('/home/user/projects')
  expect(document.body.textContent).toContain('No folders here.')
  document
    .querySelector<HTMLButtonElement>('[aria-label="Up one folder"]')!
    .click()
  await settle()
  expect(button('models')).toBeDefined()
  await enter('Folder path', '/disk')
  expect(button('renders')).toBeDefined()
  await enter('Folder path', '/missing')
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    'This folder does not exist.',
  )
  expect(field('Folder path').value).toBe('/disk')
  expect(button('renders')).toBeDefined()
  await enter('Folder path', '/private')
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    'Cannot open this folder.',
  )
  button('New folder').click()
  await settle()
  expect(document.activeElement).toBe(field('Folder name'))
  key(field('Folder name'), 'Escape')
  expect(field('Folder name')).toBeNull()
  expect(document.querySelector('dialog')).not.toBeNull()
  button('New folder').click()
  await enter('Folder name', 'denied')
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    'Could not make the folder.',
  )
  expect(field('Folder path').value).toBe('/disk')
  await enter('Folder name', 'new renders')
  expect(field('Folder path').value).toBe('/disk/new renders')
  expect(field('Folder name')).toBeNull()
  button('Choose this folder').click()
  expect(chosen).toBe('/disk/new renders')
})
