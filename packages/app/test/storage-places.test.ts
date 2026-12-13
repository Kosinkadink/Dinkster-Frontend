import { expect, it, vi } from 'vitest'
import type { DinksterConnection, MountDescriptor } from '@dinkster/client'
import { fetchSavePlaces } from '../src/storage-places.js'

it('offers the Storage places that are not model folders as save places', async () => {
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
  expect(places.mounts.map((mount) => mount.id)).toEqual(['output', 'renders'])
  expect(places.activeOutputMount).toBe('output')
  vi.spyOn(connection, 'fetchModelSettings').mockResolvedValueOnce({ locations: [
    { id: 'models', folderName: 'Models', mounts: ['models-checkpoint'], folderMounts: ['models'] },
    { id: 'downloads', folderName: 'Models', mounts: ['downloads-lora'], folderMounts: [] },
  ] } as unknown as Awaited<ReturnType<DinksterConnection['fetchModelSettings']>>)
  expect((await fetchSavePlaces(connection)).mounts.map((mount) => mount.id)).toEqual(['output', 'renders'])
  vi.spyOn(connection, 'fetchModelSettings').mockRejectedValueOnce(new Error('Model folders unavailable'))
  await expect(fetchSavePlaces(connection)).rejects.toThrow('Model folders unavailable')
})
