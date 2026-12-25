import { render } from 'solid-js/web'
import Save from 'lucide-solid/icons/save'
import { uuidv4 } from '@dinkster/core'
import { ProductButton, ProductDialog } from '@dinkster/ui'
import type { AppState } from './app-state.js'
import type { DinksterDesktopBridge, UpdateRestart } from './desktop-bridge.js'
import { useAppMessage } from './locale.js'
import { isPageTab } from './page-tabs.js'
import { AppProductStringsProvider } from './product-strings.js'

function documents(app: AppState) {
  const workflows = app.tabs.get().map(tab => {
    const revision = tab.store.revision
    return {
      unchanged: () => app.tabs.get().some(current => current.id === tab.id && current.store === tab.store && current.store.revision === revision),
      dirty: () => app.isTabDirty(tab.id),
      save: () => app.saveWorkflow(tab.id),
    }
  })
  const pages = app.pages.tabs().filter(isPageTab).flatMap(({ document }) => {
    if (!document) return []
    const snapshot = JSON.stringify(document.snapshot())
    return [{
      unchanged: () => app.pages.tabs().some(tab => isPageTab(tab) && tab.document === document) && JSON.stringify(document.snapshot()) === snapshot,
      dirty: () => document.dirty?.() ?? false,
      save: async () => {
        if (!document.save) return false
        await document.save()
        return !document.dirty?.()
      },
    }]
  })
  return [...workflows, ...pages]
}

export function listenForUpdateRestart(bridge: DinksterDesktopBridge, editors: Set<AppState>) {
  if (!bridge.onUpdateRestart || !bridge.replyUpdateRestart) return
  type Reply = Parameters<NonNullable<typeof bridge.replyUpdateRestart>>[0]['result']
  let active: {
    request: UpdateRestart
    revision: string
    editors: AppState[]
    settings: HTMLDialogElement | null
    docs: ReturnType<typeof documents>
    phase: 'preparing' | 'prepared' | 'confirming' | 'confirmed' | 'saving' | 'saved' | 'committed'
    timer?: ReturnType<typeof setTimeout>
    cancel?: () => void
  } | undefined

  function release() {
    if (!active) return
    clearTimeout(active.timer)
    active.cancel?.()
    for (const app of active.editors) app.updatePending = false
    if (active.settings) active.settings.inert = false
    document.body.inert = false
    active = undefined
  }

  async function handle(request: UpdateRestart): Promise<Reply> {
    const { attempt, phase, offerSha256, version } = request
    if (request.protocol !== 1 || !attempt || !version || !/^[a-f0-9]{64}$/.test(offerSha256)) return 'blocked'
    if (active && (attempt !== active.request.attempt || offerSha256 !== active.request.offerSha256 || version !== active.request.version)) return 'blocked'
    if (phase === 'abort') {
      release()
      return 'ready'
    }
    const remaining = Date.parse(request.deadline) - Date.now()
    if (!(remaining > 0)) return 'blocked'
    if (phase === 'prepare') {
      const settings = document.querySelector<HTMLDialogElement>('dialog[open][data-modal="settings"]')
      if (active || document.body.inert || settings?.inert || document.querySelector('dialog[open]:not([data-modal="settings"])')) return 'blocked'
      active = { request, revision: uuidv4(), editors: [...editors], settings, docs: [], phase: 'preparing' }
      for (const app of editors) app.updatePending = true
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      // A modal escapes inertness inherited from the body.
      if (settings) settings.inert = true
      document.body.inert = true
    }
    const run = active
    if (!run || run.phase === 'committed') return 'blocked'
    clearTimeout(run.timer)
    run.timer = setTimeout(release, remaining)
    const current = () => active === run && Date.now() < Date.parse(request.deadline) && editors.size === run.editors.length &&
      run.editors.every(app => editors.has(app) && !app.disposed)
    const unchanged = () => current() && run.docs.every(doc => doc.unchanged()) && run.docs.length === run.editors.flatMap(documents).length
    const dirty = () => run.docs.some(doc => doc.dirty())
    if (phase === 'prepare') {
      await Promise.all(run.editors.map(app => app.prepareForReload()))
      if (!current()) return 'blocked'
      run.docs = run.editors.flatMap(documents)
      run.phase = 'prepared'
      return dirty() ? 'dirty' : 'ready'
    }
    if (!unchanged()) return 'blocked'
    if (phase === 'confirm' && run.phase === 'prepared') {
      run.phase = 'confirming'
      const host = document.body.appendChild(document.createElement('div'))
      let dispose: (() => void) | undefined
      try {
        const consent = await new Promise<boolean>(resolve => {
          run.cancel = () => resolve(false)
          dispose = render(() => {
            const message = useAppMessage()
            return <AppProductStringsProvider><ProductDialog size="confirmation" title={message('desktopUpdate.confirm')}
              dismissLabel={message('desktopUpdate.later')} onDismiss={() => resolve(false)}
              action={<ProductButton icon={Save} intent="add" fill="solid" onClick={() => resolve(true)}>{message('desktopUpdate.save')}</ProductButton>}>
              <p>{message('desktopUpdate.description', { version })}</p>
            </ProductDialog></AppProductStringsProvider>
          }, host)
        })
        if (!consent) return 'later'
        if (!unchanged()) return 'blocked'
        run.phase = 'confirmed'
        return 'save-all'
      } finally {
        dispose?.()
        host.remove()
      }
    }
    if (run.phase !== 'prepared' && run.phase !== 'confirmed' && run.phase !== 'saved') return 'blocked'
    if (phase === 'save' && run.phase !== 'saved') {
      run.phase = 'saving'
      for (const doc of run.docs) {
        if (!current() || !doc.unchanged() || (doc.dirty() && !await doc.save())) return 'blocked'
      }
      await Promise.all(run.editors.map(app => app.prepareForReload()))
      if (!unchanged() || dirty()) return 'blocked'
      run.phase = 'saved'
      return 'saved'
    }
    if (phase !== 'commit' || dirty()) return 'blocked'
    run.phase = 'committed'
    clearTimeout(run.timer)
    return 'ready'
  }

  return bridge.onUpdateRestart(request => {
    const { protocol, attempt, phase } = request
    const matches = !active || (active.request.attempt === attempt && active.request.offerSha256 === request.offerSha256 && active.request.version === request.version)
    const revision = matches ? active?.revision : uuidv4()
    const result = handle(request)
    if (phase === 'abort') return
    const documentRevision = revision ?? active?.revision ?? uuidv4()
    void result.catch(() => 'blocked' as const).then(async result => {
      if (active?.revision === documentRevision && active.phase !== 'committed' && (result === 'blocked' || result === 'later')) release()
      await bridge.replyUpdateRestart!({ protocol, attempt, phase, documentRevision, result })
    }).catch(() => {
      if (active?.revision === documentRevision && active.phase !== 'committed') release()
    })
  })
}
