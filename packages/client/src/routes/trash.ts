import { callRoute, type RouteMethods, type RouteTransport } from '../http-endpoint.js'

interface OutputLocation { project: string; location: string; digest: string }
interface SelectedOutput extends OutputLocation { id: string; confirmed: boolean }
interface TrashRights { delete: boolean; restore: boolean; purge: boolean }
interface TrashItem { id: string; location: string; mediaType: string; size: number; removed: number | null; expires: number | null }

export class TrashRoutes implements RouteMethods<'trash'> {
  constructor(private readonly transport: RouteTransport) {}

  async trash(project: string, signal: AbortSignal): Promise<TrashRights & { items: TrashItem[]; seconds: number | null; configure: boolean }> {
    return (await callRoute(this.transport, 'trash', 'trash', { query: { project, scope: 'local' }, signal })).json()
  }

  async inspectOutput(target: OutputLocation, signal: AbortSignal): Promise<TrashRights & { item: TrashItem | null; retained: boolean; removeOnly: boolean; configureFolder: boolean }> {
    return (await callRoute(this.transport, 'trash', 'inspectOutput', { body: { ...target, scope: 'local' }, signal })).json()
  }

  async trashFolder(target: OutputLocation & { id: string; physical: boolean }): Promise<void> {
    await callRoute(this.transport, 'trash', 'trashFolder', { body: { ...target, scope: 'local' } })
  }

  async moveOutput(target: SelectedOutput): Promise<{ item: TrashItem }> {
    return (await callRoute(this.transport, 'trash', 'moveOutput', { body: { ...target, scope: 'local' } })).json()
  }

  async deleteOutput(target: SelectedOutput): Promise<void> {
    await callRoute(this.transport, 'trash', 'deleteOutput', { body: { ...target, scope: 'local' } })
  }

  async restoreOutput(project: string, id: string): Promise<void> {
    await callRoute(this.transport, 'trash', 'restoreOutput', { body: { project, scope: 'local', id } })
  }

  async purgeTrash(project: string, ids: readonly string[]): Promise<void> {
    await callRoute(this.transport, 'trash', 'purgeTrash', { body: { project, scope: 'local', ids, confirmed: true } })
  }

  async trashRetention(project: string, seconds: number | null): Promise<void> {
    await callRoute(this.transport, 'trash', 'trashRetention', { body: { project, scope: 'local', seconds } })
  }
}
