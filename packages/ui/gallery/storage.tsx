import { Show, createSignal } from 'solid-js'
import { DinksterConnection, type ModelSettingsState } from '../../client/src/index.js'
import { asConnectionId } from '@dinkster/core'
import { StorageFolders } from '../../app/src/StoragePanel.js'
import { ProductField, ProductSection, ProductSelect } from '../src/index.js'

const scenes = [
  { value: 'places', label: 'Four places' },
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

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'Content-Type': 'application/json' },
})

/** A large model folder that is also a mount, saves, added files and a separate download folder, with sizes like a real library. */
function PlacesExample() {
  const home = '/home/name/Dinkster/Models'
  const library = '/home/name/.local/state/dinkster/user-instance/library'
  const ready = { mode: 'readwrite', state: 'ready', priority: 0 } as const
  const kinds = [
    ['diffusion', 'diffusion_models', 349, 4640883435082], ['checkpoint', 'checkpoints', 124, 940765301851],
    ['text-encoder', 'text_encoders', 101, 719230187790], ['lora', 'loras', 161, 176019409140],
    ['controlnet', 'controlnet', 166, 84568360524], ['vae', 'vae', 88, 54969614759],
    ['upscaler', 'upscale_models', 9, 1533815643], ['embedding', 'embeddings', 10, 10661040],
  ] as const
  const modelMounts = kinds.map(([kind, folder, count, bytes]) => ({ ...ready, id: `models-${kind}`, source: 'shared-models', kind: `model/${kind}`,
    path: `${home}/${folder}`, entryCount: count, folderSize: { status: 'available', bytes, folder: `models-${folder}` } }))
  const downloadMounts = [['checkpoint', 'checkpoints', 0, 0], ['lora', 'loras', 0, 0], ['vae', 'vae', 1, 4895612]].map(([kind, folder, count, bytes]) => ({
    ...ready, id: `downloads-${kind}`, source: 'shared-models', kind: `model/${kind}`, path: `/mnt/data2/Dinkster/Models/${folder}`,
    entryCount: count, folderSize: { status: 'available', bytes, folder: `downloads-${folder}` } }))
  const mounts = [
    { ...ready, id: 'models', source: 'config', path: home, entryCount: 1949, folderSize: { status: 'available', bytes: 6632808131814, folder: 'models' } },
    { ...ready, id: 'output', source: 'config', path: `${library}/output`, entryCount: 2, folderSize: { status: 'available', bytes: 14680064, folder: 'output' } },
    { ...ready, id: 'imports', source: 'config', path: `${library}/imports`, entryCount: 1, folderSize: { status: 'available', bytes: 88244, folder: 'imports' } },
    ...modelMounts, ...downloadMounts,
  ]
  const locations = [
    { id: 'models', path: home, mode: 'readwrite', visibility: 'default-on' },
    { id: 'downloads', path: '/mnt/data2/Dinkster/Models', mode: 'readwrite', visibility: 'default-on' },
  ] as const
  const state = {
    settings: { version: 1, locations, downloadLocation: 'downloads' },
    locations: locations.map((row) => ({ ...row, enabled: true, active: true,
      mounts: (row.id === 'models' ? modelMounts : downloadMounts).map((mount) => mount.id),
      space: { status: 'available', filesystem: row.id, freeBytes: row.id === 'models' ? 491899367424 : 3743302799360 } })),
    revision: 'gallery', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
  }
  const connection = new DinksterConnection({
    id: asConnectionId('gallery-storage-places'), baseUrl: 'https://storage.example.test', clientId: 'gallery',
    fetchFn: async (url) => {
      const path = new URL(url).pathname
      if (path === '/api/mounts') return json({ project: 'default', revision: 'gallery', outputMount: 'output', importMount: 'imports',
        mountChangesAllowed: true, restartRequired: false, pendingRemovals: [], mounts })
      if (path === '/api/mounts/locations') return json({ importMount: 'imports', mounts })
      if (path === '/api/models/settings') return json(state)
      if (path === '/api/models/locations/models/children') return json({
        location: 'models', revision: state.revision, knownKinds: ['model/lora', 'model/vae'],
        children: { status: 'available', entries: ['SEEDVR2', 'depthanything', 'moge', 'sam2', 'sams', 'tts', 'onnx']
          .map((name) => ({ name, kinds: [], state: 'available' })) },
      })
      if (path === '/api/models/locations/downloads/children') return json({
        location: 'downloads', revision: state.revision, knownKinds: [], children: { status: 'available', entries: [] },
      })
      throw new Error(`Unexpected Storage gallery request: ${path}`)
    },
  })
  return <StorageFolders connection={connection} backendUrl="" onOpenAssets={() => {}} onOpenModels={() => {}} />
}

export function StorageGallery() {
  const requested = new URLSearchParams(window.location.search).get('storageState')
  const [scene, setScene] = createSignal(scenes.find((row) => row.value === requested)?.value ?? 'places')
  return <ProductSection title="Storage places" description="The Storage panel with example replies. Assignment and undo stay in this gallery; no files or real folder settings change.">
    <ProductField label="Example">
      {(attributes) => <ProductSelect id={attributes.id} value={scene()} options={scenes} onChange={(value) => setScene(value as typeof scenes[number]['value'])} />}
    </ProductField>
    <Show when={scene()} keyed>{(current) => current === 'places' ? <PlacesExample /> : <StorageExample scene={current} />}</Show>
  </ProductSection>
}
