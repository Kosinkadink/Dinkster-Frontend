import type { BrowserContext } from '@playwright/test'

/** Exercise the shared document authority through the Desktop host contract. */
export async function desktopWindows(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const params = new URLSearchParams(location.search)
    const id = params.get('dinksterWindow') ?? 'primary'
    const panelId = params.get('dinksterPanel')
    const workflowId = params.get('dinksterWorkflow')
    const current = panelId ? { id, kind: 'panel', panelId, returnPlacement: 'rail' }
      : workflowId ? { id, kind: 'workflow', workflowId } : { id, kind: 'primary' }
    Object.assign(window, { dinksterDesktop: {
      locale: async () => 'en-US', info: async () => ({}),
      windowContext: async () => current,
      windowLayout: async () => ({ windows: [{ id: 'primary', kind: 'primary' }, { id: 'peer', kind: 'primary' }] }),
      onWindowLayout: () => () => undefined,
      takeDeepLinks: async () => [], onDeepLinkPending: () => () => undefined,
      connectionCredentials: async () => ({ custody: false, profiles: [] }),
      workflowDestination: async () => id === 'primary' ? 'peer' : 'primary',
      focusWorkspace: async () => true,
    } })
  })
}
