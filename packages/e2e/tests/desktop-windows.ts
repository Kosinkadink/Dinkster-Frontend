import type { BrowserContext } from '@playwright/test'

/** Exercise the shared document authority through the Desktop host contract. */
export async function desktopWindows(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const primary = { id: 'primary', kind: 'primary' }
    const current = () => {
      const params = new URLSearchParams(location.search)
      const id = params.get('dinksterWindow') ?? 'primary'
      const panelId = params.get('dinksterPanel')
      const workflowId = params.get('dinksterWorkflow')
      return panelId ? { id, kind: 'panel', panelId, returnPlacement: 'rail' }
        : workflowId ? { id, kind: 'workflow', workflowId } : primary
    }
    let notify: ((layout: { windows: object[] }) => void) | undefined
    window.addEventListener('redock', () => notify?.({ windows: [primary] }))
    Object.assign(window, { dinksterDesktop: {
      locale: async () => 'en-US', info: async () => ({}),
      windowContext: async () => current(),
      windowLayout: async () => ({ windows: current() === primary ? [primary] : [primary, current()] }),
      onWindowLayout: (listener: typeof notify) => {
        notify = listener
        return () => { notify = undefined }
      },
      openWorkflowWindow: async (workflowId: string) => {
        const query = new URLSearchParams({ dinksterWindow: 'peer', dinksterWorkflow: workflowId })
        const peer = window.open(`/?${query}`)
        if (peer) notify?.({ windows: [primary, { id: 'peer', kind: 'workflow', workflowId }] })
      },
      redockWindow: async () => {
        window.opener?.dispatchEvent(new Event('redock'))
        window.close()
      },
      takeDeepLinks: async () => [], onDeepLinkPending: () => () => undefined,
      connectionCredentials: async () => ({ custody: false, profiles: [] }),
    } })
  })
}
