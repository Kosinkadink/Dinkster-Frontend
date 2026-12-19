import { expect, it, vi } from 'vitest'
import type { DinksterConnection, MountDescriptor } from '@dinkster/client'
import { fetchSavePlaces } from '../src/storage-places.js'

it('hides only per-kind choices and retains all mount facts for stored save targets', async () => {
  const mounts: MountDescriptor[] = [
    { id: 'models', mode: 'readwrite', state: 'ready', source: 'config', path: '/home/name/Models/' },
    { id: 'output', mode: 'readwrite', state: 'ready', source: 'config', path: '/home/name/library/output' },
    { id: 'models-checkpoint', mode: 'readwrite', state: 'ready', source: 'shared-models', kind: 'model/checkpoint', path: '/home/name/Models/checkpoints' },
    { id: 'downloads-lora', mode: 'readwrite', state: 'ready', path: '/mnt/Models/loras' },
    { id: 'renders', mode: 'readwrite', state: 'ready', path: '/home/name/Models/renders' },
  ]
  const connection = {
    fetchMountSettings: async () => ({ mounts, activeOutputMount: 'output' }),
    fetchModelSettings: async () => ({ locations: [
      { id: 'models', path: '/home/name/Models', mounts: ['models-checkpoint'] },
      { id: 'downloads', path: '/mnt/Models', mounts: ['downloads-lora'] },
    ] }),
  } as unknown as DinksterConnection
  const places = await fetchSavePlaces(connection)
  expect(places.mounts).toEqual(mounts)
  expect(places.mounts.filter((mount) => !places.hiddenMounts?.includes(mount.id)).map((mount) => mount.id)).toEqual(['models', 'output', 'renders'])
  expect(places.hiddenMounts).toEqual(['models-checkpoint', 'downloads-lora'])
  expect(places.activeOutputMount).toBe('output')
  vi.spyOn(connection, 'fetchModelSettings').mockRejectedValueOnce(new Error('Model folders unavailable'))
  await expect(fetchSavePlaces(connection)).rejects.toThrow('Model folders unavailable')
})
