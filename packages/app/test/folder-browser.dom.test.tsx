// @vitest-environment happy-dom

import { render } from 'solid-js/web'
import { Show, createSignal } from 'solid-js'
import { afterEach, expect, it, vi } from 'vitest'
import {
  ProductFolderDialog,
  ProductFolderError,
  ProductButton,
  ProductTextInput,
  type ProductFolderSource,
} from '@dinkster/ui'
import { createFolderChooser } from '../src/ChooseFolder.js'
import { MountFolderForm } from '../src/MountFolderForm.js'

let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete window.dinksterDesktop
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
const field = (name: string) => {
  if (
    name === 'Folder path' &&
    !document.querySelector('input[aria-label="Folder path"]')
  )
    document
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Type a folder path"]',
      )
      ?.click()
  return document.querySelector<HTMLInputElement>(
    `input[aria-label="${name}"]`,
  )!
}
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

it('waits for the initial folder answer, keeps its slow sign visible, and retains navigation and recovery', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  let answer!: (value: Awaited<ReturnType<ProductFolderSource['open']>>) => void
  let failure!: (reason: unknown) => void
  const source: ProductFolderSource = {
    open: () =>
      new Promise((resolve, reject) => {
        answer = resolve
        failure = reject
      }),
    create: async () => {
      throw new Error('Unexpected creation')
    },
  }
  dispose = render(
    () => (
      <ProductFolderDialog
        places={[{ path: '/home', label: 'Home' }]}
        source={source}
        onChoose={() => undefined}
        onDismiss={() => undefined}
      />
    ),
    document.body,
  )
  expect(document.body.textContent).not.toContain('No folders here.')
  expect(document.querySelector('[role="status"]')).toBeNull()
  await vi.advanceTimersByTimeAsync(199)
  expect(document.querySelector('[role="status"]')).toBeNull()
  await vi.advanceTimersByTimeAsync(1)
  expect(document.querySelector('[role="status"]')?.textContent).toContain(
    'Loading',
  )
  answer({
    path: '/home',
    parent: '/',
    folders: [{ name: 'models', path: '/home/models' }],
  })
  await vi.advanceTimersByTimeAsync(299)
  expect(document.querySelector('[role="status"]')).not.toBeNull()
  expect(button('models')).toBeUndefined()
  await vi.advanceTimersByTimeAsync(1)
  expect(document.querySelector('[role="status"]')).toBeNull()
  expect(document.querySelector('input[aria-label="Folder path"]')).toBeNull()
  expect(field('Folder path').value).toBe('/home')
  const row = button('models')
  row.click()
  await vi.advanceTimersByTimeAsync(1000)
  expect(button('models')).toBe(row)
  expect(field('Folder path').value).toBe('/home')
  expect(document.querySelector('[role="status"]')).toBeNull()
  failure(new ProductFolderError('cannot-open'))
  await settle()
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    'Cannot open this folder.',
  )
  expect(button('models')).toBe(row)
  await enter('Folder path', '/empty')
  answer({ path: '/empty', parent: '/', folders: [] })
  await settle()
  expect(field('Folder path').value).toBe('/empty')
  expect(document.body.textContent).toContain('No folders here.')
  expect(document.querySelector('[role="alert"]')).toBeNull()

  for (const stage of ['opening', 'navigation']) {
    for (const action of ['Cancel', 'Close']) {
      dispose?.()
      const [open, setOpen] = createSignal(true)
      let signal: AbortSignal | undefined
      dispose = render(
        () => (
          <Show when={open()}>
            <ProductFolderDialog
              places={[{ path: '/home', label: 'Home' }]}
              source={{
                ...source,
                open: (path, nearest, nextSignal) => {
                  signal = nextSignal
                  return source.open(path, nearest, nextSignal)
                },
              }}
              onChoose={() => {
                throw new Error('Unexpected choice')
              }}
              onDismiss={() => setOpen(false)}
            />
          </Show>
        ),
        document.body,
      )
      if (stage === 'navigation') {
        answer({
          path: '/home',
          parent: '/',
          folders: [{ name: 'models', path: '/home/models' }],
        })
        await vi.advanceTimersByTimeAsync(0)
        button('models').click()
      }
      await vi.advanceTimersByTimeAsync(200)
      expect(button('Cancel').disabled).toBe(false)
      const close = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Close"]',
      )!
      expect(close).not.toBeNull()
      expect(close.disabled).toBe(false)
      if (action === 'Cancel') button('Cancel').click()
      else close.click()
      await settle()
      expect(document.querySelector('dialog')).toBeNull()
      expect(signal?.aborted).toBe(true)
      if (action === 'Cancel')
        answer({ path: '/late', parent: '/', folders: [] })
      else failure(new Error('Late read failure'))
      await vi.advanceTimersByTimeAsync(500)
      expect(document.querySelector('dialog')).toBeNull()
      expect(document.querySelector('[role="alert"]')).toBeNull()
    }
  }
})

it('reopens known folders immediately, refreshes unchanged rows in place, and isolates other paths', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  let answer!: (value: Awaited<ReturnType<ProductFolderSource['open']>>) => void
  const owner = {}
  const listing = {
    path: '/home',
    parent: '/',
    folders: [{ name: 'models', path: '/home/models' }],
  }
  const mount = (path: string) => {
    dispose = render(
      () => (
        <ProductFolderDialog
          places={[{ path: '/home', label: 'Home' }]}
          initialPath={path}
          source={{
            readIdentity: () => ({ owner, key: 'local' }),
            open: () =>
              new Promise((resolve) => {
                answer = resolve
              }),
            create: async (parent, name) => ({
              path: `${parent}/${name}`,
              parent,
              folders: [],
            }),
          }}
          onChoose={() => undefined}
          onDismiss={() => undefined}
        />
      ),
      document.body,
    )
  }
  mount('/home')
  answer(listing)
  await vi.advanceTimersByTimeAsync(0)
  expect(button('models')).toBeDefined()
  dispose?.()
  mount('/home')
  const row = button('models')
  expect(row).toBeDefined()
  expect(field('Folder path').value).toBe('/home')
  expect(button('Choose "home"').disabled).toBe(false)
  await vi.advanceTimersByTimeAsync(600)
  expect(document.querySelector('[role="status"]')).toBeNull()
  answer({
    ...listing,
    folders: listing.folders.map((folder) => ({ ...folder })),
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(button('models')).toBe(row)
  await enter('Folder path', '/home')
  answer({
    ...listing,
    folders: listing.folders.map((folder) => ({ ...folder })),
  })
  await vi.advanceTimersByTimeAsync(0)
  const refreshedRow = button('models')
  await enter('Folder path', '/home')
  answer({
    ...listing,
    folders: [{ name: 'imports', path: '/home/imports' }, ...listing.folders],
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(button('models')).toBe(refreshedRow)
  expect(button('imports')).toBeDefined()
  dispose?.()
  mount('/disk')
  expect(button('models')).toBeUndefined()
  expect(document.body.textContent).not.toContain('No folders here.')
  answer({ path: '/disk', parent: '/', folders: [] })
  await vi.advanceTimersByTimeAsync(0)
  expect(document.body.textContent).toContain('No folders here.')
  dispose?.()
  mount('/disk')
  expect(document.body.textContent).toContain('No folders here.')
  expect(button('Choose "disk"').disabled).toBe(false)
  button('New folder').click()
  await enter('Folder name', 'renders')
  await vi.advanceTimersByTimeAsync(0)
  expect(field('Folder path').value).toBe('/disk/renders')
  dispose?.()
  mount('/disk')
  expect(document.body.textContent).not.toContain('No folders here.')
  expect(button('Choose ""').disabled).toBe(true)
})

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
  expect(field('Folder path').value).toBe('/missing')
  expect(button('Choose "disk"').disabled).toBe(false)
  button('Choose "disk"').click()
  expect(chosen).toBeUndefined()
  expect(button('renders')).toBeDefined()
  await enter('Folder path', '/private')
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    'Cannot open this folder.',
  )
  expect(field('Folder path').value).toBe('/private')
  field('Folder path').value = '/disk'
  field('Folder path').dispatchEvent(new Event('input', { bubbles: true }))
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(button('Choose "disk"').disabled).toBe(false)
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
  button('Choose "new renders"').click()
  expect(chosen).toBe('/disk/new renders')
})

function FolderField() {
  const chooser = createFolderChooser()
  const [path, setPath] = createSignal('/old/folder')
  return (
    <>
      <ProductTextInput
        aria-label="Destination"
        value={path()}
        onInput={(event) => setPath(event.currentTarget.value)}
      />
      <Show when={chooser.available()}>
        <ProductButton
          onClick={async () => {
            const next = await chooser.choose(path())
            if (next !== undefined) setPath(next)
          }}
        >
          Choose folder
        </ProductButton>
      </Show>
      <chooser.Dialog />
    </>
  )
}

it('hides the chooser when the engine offers no places but retains the caller field', async () => {
  vi.stubGlobal(
    'fetch',
    async () => new Response(JSON.stringify({ places: [] })),
  )
  dispose = render(() => <FolderField />, document.body)
  await vi.waitFor(() => expect(field('Destination').value).toBe('/old/folder'))
  await settle()
  expect(button('Choose folder')).toBeUndefined()
  field('Destination').value = '/typed/folder'
  field('Destination').dispatchEvent(new Event('input', { bubbles: true }))
  expect(field('Destination').value).toBe('/typed/folder')
})

it('uses the agreed browser routes and returns the created canonical folder to the caller', async () => {
  let created = false
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://localhost')
    const answer = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status })
    if (url.pathname === '/supervisor/folders/places')
      return answer({
        places: [
          { kind: 'home', name: 'Home', path: '/home', freeBytes: null },
        ],
      })
    if (
      url.pathname === '/supervisor/folders/create' &&
      init?.method === 'POST'
    ) {
      const body = JSON.parse(String(init.body)) as {
        parent: string
        name: string
      }
      if (body.parent !== '/home' || body.name !== 'renders')
        return answer({ error: 'cannot-create' }, 409)
      created = true
      return answer({ path: '/home/renders' }, 201)
    }
    if (url.pathname === '/supervisor/folders') {
      const path = url.searchParams.get('path')
      if (path === '/old/folder' && url.searchParams.get('nearest') === 'true')
        return answer({ path: '/home', parent: '/', folders: [] })
      if (
        path === '/home/renders' &&
        created &&
        !url.searchParams.has('nearest')
      )
        return answer({ path, parent: '/home', folders: [] })
      return answer({ error: 'not-found' }, 404)
    }
    throw new Error(`Unexpected folder request ${url.pathname}`)
  })
  dispose = render(() => <FolderField />, document.body)
  await vi.waitFor(() => expect(button('Choose folder')).toBeDefined())
  button('Choose folder').click()
  await vi.waitFor(() => expect(field('Folder path').value).toBe('/home'))
  button('New folder').click()
  await enter('Folder name', 'renders')
  await vi.waitFor(() =>
    expect(field('Folder path').value).toBe('/home/renders'),
  )
  button('Choose "renders"').click()
  await vi.waitFor(() =>
    expect(field('Destination').value).toBe('/home/renders'),
  )
  expect(document.querySelector('dialog')).toBeNull()
})

it('keeps Desktop native choosing and cancellation behind the same call', async () => {
  let next: string | undefined = '/native/models'
  vi.stubGlobal('dinksterDesktop', {
    fileCapabilities: async () => ({ nativeFolderChoice: true, reveal: false }),
    chooseDirectory: async () => next,
  })
  vi.stubGlobal('fetch', async () => {
    throw new Error('Native folder choice must not browse over HTTP')
  })
  dispose = render(() => <FolderField />, document.body)
  await vi.waitFor(() => expect(button('Choose folder')).toBeDefined())
  button('Choose folder').click()
  await vi.waitFor(() =>
    expect(field('Destination').value).toBe('/native/models'),
  )
  expect(document.querySelector('dialog')).toBeNull()
  next = undefined
  button('Choose folder').click()
  await settle()
  expect(field('Destination').value).toBe('/native/models')
})

it('waits for folder capability before publishing grant controls and distinguishes unavailable, failed and refused reads', async () => {
  const pending: { url: string; resolve: (response: Response) => void }[] = []
  vi.stubGlobal(
    'fetch',
    (url: string) =>
      new Promise<Response>((resolve) => pending.push({ url, resolve })),
  )
  const [backend, setBackend] = createSignal('/first')
  dispose = render(
    () => (
      <MountFolderForm
        backendUrl={backend()}
        connection={{
          addMount: async () => {
            throw new Error('Not submitted')
          },
        }}
      />
    ),
    document.body,
  )
  await vi.waitFor(() => expect(pending).toHaveLength(1))
  expect(document.querySelector('#folder-purpose')).not.toBeNull()
  expect(button('Choose folder')).toBeUndefined()
  expect(button('Grant folder')).toBeUndefined()
  expect(document.body.textContent).toContain('Checking folders...')
  pending.shift()!.resolve(
    Response.json({
      places: [{ kind: 'home', name: 'Home', path: '/home', freeBytes: null }],
    }),
  )
  await vi.waitFor(() => expect(button('Choose folder')).toBeDefined())
  expect(document.querySelector('#desktop-mount-path')).toBeNull()

  setBackend('/unavailable')
  await vi.waitFor(() => expect(pending).toHaveLength(1))
  expect(button('Choose folder')).toBeUndefined()
  expect(document.querySelector('#desktop-mount-path')).toBeNull()
  pending.shift()!.resolve(Response.json({ places: [] }))
  await vi.waitFor(() =>
    expect(document.querySelector('#desktop-mount-path')).not.toBeNull(),
  )
  const path = document.querySelector<HTMLInputElement>('#desktop-mount-path')!
  path.value = '/typed/models'
  path.dispatchEvent(new Event('input', { bubbles: true }))
  expect(
    document.querySelector<HTMLInputElement>('#desktop-mount-id')!.value,
  ).toBe('models')
  expect(button('Choose folder')).toBeUndefined()

  setBackend('/failure')
  await vi.waitFor(() => expect(pending).toHaveLength(1))
  pending
    .shift()!
    .resolve(Response.json({ message: '/private/detail' }, { status: 503 }))
  await vi.waitFor(() =>
    expect(
      document.querySelector('button[aria-label="Try again"]'),
    ).not.toBeNull(),
  )
  expect(document.querySelector('#folder-purpose')).not.toBeNull()
  expect(document.querySelector('#desktop-mount-path')).toBeNull()
  expect(document.body.textContent).toContain('Could not check folders')
  expect(document.body.textContent).not.toContain('/private/detail')
  document
    .querySelector<HTMLButtonElement>('button[aria-label="Try again"]')!
    .click()
  await vi.waitFor(() => expect(pending).toHaveLength(1))
  pending
    .shift()!
    .resolve(Response.json({ message: '/private/detail' }, { status: 403 }))
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain('You do not have access'),
  )
  expect(document.querySelector('button[aria-label="Try again"]')).toBeNull()
  expect(document.querySelector('#desktop-mount-path')).toBeNull()
  expect(button('Grant folder')).toBeUndefined()
})

it('keeps ProductFolderDialog initial listing failure inside the list area with Try again', async () => {
  let attempt = 0
  const source: ProductFolderSource = {
    open: async (path) => {
      attempt += 1
      if (attempt === 1) throw new ProductFolderError('cannot-open')
      return {
        path,
        parent: null,
        folders: [{ name: 'projects', path: '/home/projects' }],
      }
    },
    create: async () => {
      throw new Error('unused')
    },
  }
  dispose = render(
    () => (
      <ProductFolderDialog
        places={[{ path: '/home', label: 'Home' }]}
        source={source}
        onChoose={() => undefined}
        onDismiss={() => undefined}
      />
    ),
    document.body,
  )
  await vi.waitFor(() =>
    expect(
      document.querySelector('.dinkster-folder-list')?.textContent,
    ).toContain('Cannot open this folder.'),
  )
  expect(
    document.querySelector('.dinkster-folder-dialog > .dinkster-field-error'),
  ).toBeNull()
  const retry = [
    ...document.querySelectorAll('.dinkster-folder-list button'),
  ].find((entry) => entry.textContent?.trim() === 'Try again') as
    | HTMLButtonElement
    | undefined
  expect(retry).toBeDefined()
  retry!.click()
  await vi.waitFor(() =>
    expect(
      document.querySelector('.dinkster-folder-list')?.textContent,
    ).toContain('projects'),
  )
})
