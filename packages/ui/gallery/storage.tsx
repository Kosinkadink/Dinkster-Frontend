import { Show, createSignal } from 'solid-js'
import { DinksterConnection, type ModelSettingsState } from '../../client/src/index.js'
import { asConnectionId } from '@dinkster/core'
import { StorageFolders } from '../../app/src/StoragePanel.js'
import { ProductField, ProductSection, ProductSelect } from '../src/index.js'

const scenes = [
  { value: 'found', label: 'Sub-folders found' },
  { value: 'many', label: '17 sub-folders' },
  { value: 'assigned', label: 'Kind assigned' },
  { value: 'child', label: 'Sub-folder cannot be read' },
  { value: 'unavailable', label: 'Discovery unavailable' },
  { value: 'root', label: 'Folder cannot be reached' },
  { value: 'stale', label: 'Changed elsewhere on next edit' },
] as const

function StorageExample(props: { readonly scene: string }) {
  const parent = { id: 'models', path: '/models', mode: 'read' as const, visibility: 'default-on' as const }
  const child = { ...parent, id: 'models-portraits', path: '/models/portraits', kind: 'model/lora' }
  const locations = props.scene === 'assigned' ? [parent, child] : [parent]
  let state: ModelSettingsState = {
    settings: { version: 1, locations, downloadLocation: null },
    locations: locations.map((row) => ({ ...row, enabled: true, active: true,
      mounts: row.id === 'models' ? ['models-portraits'] : ['models-portraits-lora'],
      ...(props.scene === 'root' ? { readError: 'model root unavailable' } : {}),
    })),
    revision: 'gallery', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
  }
  let conflict = props.scene === 'stale'
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
    status, headers: { 'Content-Type': 'application/json' },
  })
  const connection = new DinksterConnection({
    id: asConnectionId(`gallery-storage-${props.scene}`), baseUrl: 'https://storage.example.test', clientId: 'gallery',
    fetchFn: async (url, init) => {
      const path = new URL(url).pathname
      if (path.endsWith('/retry')) return json({})
      if (path === '/api/mounts' || path === '/api/mounts/locations') return json({
        mounts: [
          { id: 'models-portraits', path: '/models/portraits', mode: 'read', state: 'ready', source: 'shared-models',
            kind: 'model/portraits', entryCount: 7, folderSize: { status: 'available', bytes: 16384, folder: 'portraits' } },
          ...state.settings.locations.filter((row) => row.kind).map((row) => ({
            id: `${row.id}-lora`, path: row.path, mode: 'read', state: 'ready', source: 'shared-models',
            kind: row.kind, entryCount: 7, folderSize: { status: 'available', bytes: 16384, folder: 'portraits' },
          })),
        ], mountChangesAllowed: true,
      })
      if (path === '/api/models/settings' && init?.method === 'PUT') {
        const body = JSON.parse(init.body as string) as { settings: ModelSettingsState['settings']; revision: string }
        if (conflict) {
          conflict = false
          state = { ...state, revision: 'changed-elsewhere', settings: { ...state.settings, readFoldersWhileRunning: true } }
        }
        if (body.revision !== state.revision) return json({ error: 'Model folders changed' }, 409)
        state = { ...state, settings: body.settings, revision: `${state.revision}-saved`,
          locations: body.settings.locations.map((row) => ({ ...row, enabled: true, active: true,
            mounts: row.kind ? [`${row.id}-lora`] : ['models-portraits'],
          })),
        }
        return json(state)
      }
      if (path === '/api/models/settings') return json(state)
      if (path === '/api/models/locations/models/children') return json({
        location: 'models', revision: state.revision, knownKinds: ['model/lora', 'model/vae'],
        children: props.scene === 'unavailable' || props.scene === 'root'
          ? { status: 'unavailable', reason: 'permission-denied' }
          : { status: 'available', entries: [
            { name: 'clip', kinds: ['model/text-encoder'], state: 'available' },
            ...(props.scene === 'many'
              ? ['SEEDVR2', 'depthanything', 'moge', 'sam2', 'sams', 'tts', 'onnx', 'portraits', 'style-experiments', 'audio', 'backgrounds', 'depth', 'faces', 'masks', 'motion', 'poses', 'video'].map((name) => ({ name, kinds: [], state: 'available' }))
              : [{ name: 'portraits', kinds: [], state: 'available' }, { name: 'style-experiments', kinds: [], state: 'available' }]),
            ...(props.scene === 'child' ? [{ name: 'denied', kinds: [], state: 'unavailable' }] : []),
          ] },
      })
      throw new Error(`Unexpected Storage gallery request: ${path}`)
    },
  })
  return <StorageFolders connection={connection} backendUrl="" focus={{ modelLocationId: 'models' }} onOpenAssets={() => {}} onOpenModels={() => {}} />
}

export function StorageGallery() {
  const requested = new URLSearchParams(window.location.search).get('storageState')
  const [scene, setScene] = createSignal(scenes.find((row) => row.value === requested)?.value ?? 'found')
  return <ProductSection title="Model sub-folders" description="The Storage panel with example replies. Assignment and undo stay in this gallery; no files or real folder settings change.">
    <ProductField label="Example">
      {(attributes) => <ProductSelect id={attributes.id} value={scene()} options={scenes} onChange={(value) => setScene(value as typeof scenes[number]['value'])} />}
    </ProductField>
    <Show when={scene()} keyed>{(current) => <StorageExample scene={current} />}</Show>
  </ProductSection>
}
