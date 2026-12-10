import { createSignal, Show } from 'solid-js'
import { render } from 'solid-js/web'
import { coreCommandRegistry, createSignal as coreSignal, DocumentStore, importLitegraph, inputsOf, parseDinksterSchema } from '../../../core/src/index.js'
import { WidgetEditor } from '../../../app/src/WidgetEditor.js'
import { provideRowListLookups, type RowListLookupState } from '../../../app/src/editors/InRowListEditor.js'
import { invalidatePageReads } from '../../src/page-load.js'
import '../../../app/src/locale.js'

export function mount(mode: 'remote' | 'declared') {
  const container = document.createElement('div')
  container.style.cssText = 'position:absolute;inset:0'
  document.body.replaceChildren(container)
  const schema = parseDinksterSchema('Choices', { body: [
    { kind: 'input', id: 'choice', type: { kind: 'concrete', types: ['COMBO'] }, default: 'default-value', widget: { type: 'COMBO', options: ['default-value'] } },
  ] }).schema!
  const imported = importLitegraph({ nodes: [{ id: 1, type: schema.type, widgets_values: ['saved-value'] }], links: [] }, () => schema)
  const store = new DocumentStore(imported.document!, coreCommandRegistry())
  const baseSpec = inputsOf(schema)[0]!.widget!
  const spec = mode === 'remote' ? { ...baseSpec, remote: { route: '/choices', refreshButton: true } } : baseSpec
  let answer!: (value: readonly string[]) => void
  let refuse!: (error: Error) => void
  let writes = 0
  const client = { remoteChoiceAuthority: () => 0, remoteChoices: () => new Promise<readonly string[]>((resolve, reject) => { answer = resolve; refuse = reject }) }
  const backend = { protocol: 'dinkster', scopedClient: client }
  const app = { backendsTick: coreSignal(0), backendForTab: () => backend, engineOffReason: () => undefined, dispatchEditTo: () => { writes++ } }
  const [state, setState] = createSignal<RowListLookupState>({ kind: 'loading' })
  const [open, setOpen] = createSignal(true)
  provideRowListLookups(mode === 'declared' ? () => ({ state, refresh: () => setState({ kind: 'loading' }) }) : undefined)
  const dispose = render(() => <Show when={open()}><WidgetEditor boundary={container} app={app as never} ed={{
    tab: { store } as never, graphId: 'g0', target: { kind: 'input', nodeId: 'n1', valueKey: 'choice' }, label: 'Choice',
    spec, viewId: 'core.combo', multiline: false, initial: 'saved-value',
    inRow: { look: 'flat-title', nodeTop: 120, nodeBottom: 300, storedAtOpen: 'saved-value' },
    rect: { x: 48, y: 160, width: 240, height: 24 },
  }} viewport={() => ({ x: 0, y: 0, scale: 1 })} onClose={() => setOpen(false)} /></Show>, container)
  return {
    answer: (outcome: 'populated' | 'empty' | 'failure') => {
      if (outcome === 'failure') {
        if (mode === 'remote') refuse(new Error('Options unavailable'))
        else setState({ kind: 'unavailable', reason: 'failed', refreshing: false })
      } else {
        const options = outcome === 'empty' ? [] : ['saved-value', 'blue-value', 'green-value']
        if (mode === 'remote') answer(options)
        else setState({ kind: 'ready', refreshing: false, options: options.map((value) => ({ value, label: value })) })
      }
    },
    reopen: () => {
      setOpen(false)
      invalidatePageReads(client)
      setState({ kind: 'loading' })
      setOpen(true)
    },
    writes: () => writes,
    dispose: () => { dispose(); provideRowListLookups(undefined) },
  }
}
