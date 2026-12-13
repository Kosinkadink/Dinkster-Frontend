import { Show, createSignal } from 'solid-js'
import Folder from 'lucide-solid/icons/folder'
import {
  ProductButton,
  ProductField,
  ProductFolderPath,
  ProductFolderDialog,
  ProductFolderError,
  type ProductFolderListing,
  type ProductFolderSource,
} from '../src/index.js'

export function FolderBrowserGallery() {
  const [open, setOpen] = createSignal(false)
  const [chosen, setChosen] = createSignal('')
  const folders = new Map<string, string[]>([
    ['/', ['home', 'mnt']],
    ['/home', ['sam']],
    ['/home/sam', ['dinkster']],
    [
      '/home/sam/dinkster',
      ['cpu-test', 'models', 'nightly', 'outputs', 'stable', 'workflows'],
    ],
    ['/mnt', ['fast', 'small']],
    ['/mnt/fast', ['dinkster', 'datasets', 'renders']],
    ['/mnt/small', []],
  ])
  for (const [parent, children] of [...folders])
    for (const child of children) {
      const path = `${parent === '/' ? '' : parent}/${child}`
      if (!folders.has(path)) folders.set(path, [])
    }
  const listing = (path: string): ProductFolderListing => ({
    path,
    parent: path === '/' ? null : path.slice(0, path.lastIndexOf('/')) || '/',
    folders: (folders.get(path) ?? []).map((name) => ({
      name,
      path: `${path === '/' ? '' : path}/${name}`,
    })),
  })
  const source: ProductFolderSource = {
    async open(path, nearest) {
      if (path === '/private') throw new ProductFolderError('cannot-open')
      while (!folders.has(path)) {
        if (!nearest || !path.includes('/'))
          throw new ProductFolderError('not-found')
        path = path.slice(0, path.lastIndexOf('/')) || '/'
      }
      return listing(path)
    },
    async create(parent, name) {
      const path = `${parent === '/' ? '' : parent}/${name}`
      if (name.includes('/') || name === 'denied' || folders.has(path))
        throw new Error('Cannot create folder')
      folders.set(path, [])
      folders.get(parent)!.push(name)
      return listing(path)
    },
  }
  return (
    <>
      <ProductField label="Folder">
        {(attributes) => (
          <div class="dinkster-actions">
            <ProductFolderPath id={attributes.id} value={chosen()} />
            <ProductButton icon={Folder} onClick={() => setOpen(true)}>
              Choose folder
            </ProductButton>
          </div>
        )}
      </ProductField>
      <output aria-label="Chosen folder">{chosen()}</output>
      <Show when={open()}>
        <ProductFolderDialog
          initialPath="/home/sam/dinkster"
          places={[
            { path: '/home', label: 'Home', freeBytes: 170 * 1024 ** 3 },
            { path: '/', label: '/', freeBytes: 38 * 1024 ** 3 },
            {
              path: '/mnt/fast',
              label: '/mnt/fast',
              freeBytes: 212 * 1024 ** 3,
            },
            {
              path: '/mnt/small',
              label: '/mnt/small',
              freeBytes: 12 * 1024 ** 3,
            },
          ]}
          source={source}
          onDismiss={() => setOpen(false)}
          onChoose={(path) => {
            setChosen(path)
            setOpen(false)
          }}
        />
      </Show>
    </>
  )
}
