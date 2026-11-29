import {
  Show,
  createEffect,
  createSignal,
  onCleanup,
  type Accessor,
} from 'solid-js'
import { requestFetch } from '@dinkster/client'
import {
  ProductFolderDialog,
  ProductFolderError,
  type ProductFolderListing,
  type ProductFolderPlace,
  type ProductFolderSource,
} from '@dinkster/ui'
import { desktopFileBridge } from './desktop-bridge.js'

const fetchRequest = requestFetch((url, init) => fetch(url, init))

interface FolderPlaces {
  readonly places: readonly {
    readonly kind: 'home' | 'disk'
    readonly name: string
    readonly path: string
    readonly freeBytes: number | null
  }[]
}

/** Every caller uses the same capability and choice, regardless of its shell. */
export function createFolderChooser(backendUrl: Accessor<string> = () => '') {
  const [places, setPlaces] = createSignal<readonly ProductFolderPlace[]>([])
  const [native, setNative] = createSignal(false)
  const [initialPath, setInitialPath] = createSignal<string>()
  let finish: ((path: string | undefined) => void) | undefined
  const close = (path?: string) => {
    const resolve = finish
    finish = undefined
    setInitialPath(undefined)
    resolve?.(path)
  }
  createEffect(() => {
    const base = backendUrl()
    const abort = new AbortController()
    setPlaces([])
    setNative(false)
    close()
    onCleanup(() => {
      abort.abort()
      close()
    })
    void (async () => {
      const bridge = desktopFileBridge()
      const url = new URL(base || '/', window.location.href).href
      if (bridge && (await bridge.fileCapabilities(url)).nativeFolderChoice) {
        if (!abort.signal.aborted) setNative(true)
        return
      }
      const response = await fetchRequest(
        `${base.replace(/\/$/, '')}/supervisor/folders/places`,
        { cache: 'no-store', signal: abort.signal },
      )
      if (!response.ok) return
      const body = (await response.json()) as FolderPlaces
      if (abort.signal.aborted) return
      setPlaces(
        body.places.map((place) => ({
          path: place.path,
          label: place.name,
          ...(place.freeBytes === null ? {} : { freeBytes: place.freeBytes }),
        })),
      )
    })().catch(() => undefined)
  })
  const source: ProductFolderSource = {
    async open(path, nearest) {
      const query = new URLSearchParams({
        path,
        ...(nearest ? { nearest: 'true' } : {}),
      })
      const response = await fetchRequest(
        `${backendUrl().replace(/\/$/, '')}/supervisor/folders?${query}`,
        { cache: 'no-store' },
      )
      if (!response.ok)
        throw new ProductFolderError(
          response.status === 404 ? 'not-found' : 'cannot-open',
        )
      return (await response.json()) as ProductFolderListing
    },
    async create(parent, name) {
      const base = backendUrl()
      const response = await fetchRequest(
        `${base.replace(/\/$/, '')}/supervisor/folders/create`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parent, name }),
        },
      )
      if (!response.ok) throw new Error('Could not make the folder.')
      const created = (await response.json()) as { readonly path: string }
      if (base !== backendUrl()) throw new Error('Folder connection changed.')
      return source.open(created.path, false)
    },
  }
  return {
    available: () => native() || places().length > 0,
    async choose(path = ''): Promise<string | undefined> {
      if (native()) {
        const base = backendUrl()
        const result = await desktopFileBridge()!.chooseDirectory(
          new URL(base || '/', window.location.href).href,
        )
        return base === backendUrl() ? result : undefined
      }
      if (!places().length || finish) return undefined
      return new Promise((resolve) => {
        finish = resolve
        setInitialPath(path)
      })
    },
    Dialog: () => (
      <Show when={initialPath() !== undefined}>
        <ProductFolderDialog
          places={places()}
          source={source}
          initialPath={initialPath()!}
          onChoose={close}
          onDismiss={() => close()}
        />
      </Show>
    ),
  }
}
