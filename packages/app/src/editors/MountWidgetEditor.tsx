import { createSignal, onCleanup, Show, type Component } from 'solid-js'
import type { MountSettings } from '@dinkster/client'
import { ProductButton } from '../ProductControls.js'
import { ProductActionFooter, ProductField, ProductNotice, productFieldIds } from '../ProductForm.js'
import { ProductSelect } from '../ProductSelect.js'
import { useAppMessage } from '../locale.js'
import { pageLoadFailure } from '../request-failure.js'
import { ProductPanelMessage } from '@dinkster/ui'
import { WidgetEditorController, type WidgetEditorImplementationProps, type WidgetEditorProps } from '../WidgetEditorController.js'

const MountImplementation: Component<WidgetEditorImplementationProps> = (props) => {
  const message = useAppMessage()
  const ed = props.editor.ed
  const initial = ed.initial === undefined ? ed.spec?.default : ed.initial
  const opened = typeof initial === 'string' ? initial : ''
  const [selected, setSelected] = createSignal(opened)
  const [settings, setSettings] = createSignal(undefined as MountSettings | undefined)
  const [error, setError] = createSignal(undefined as string | undefined)
  let live = true
  onCleanup(() => { live = false })
  const backend = props.editor.app.backendForTab(ed.tab)
  if (backend.protocol === 'dinkster') {
    void backend.connection.fetchMountSettings().then((value) => {
      if (live) setSettings(value)
    }).catch((reason: unknown) => {
      if (live) setError(pageLoadFailure(reason, message('request.storageLoadFailed')).message)
    })
  } else setError(message('mountWidget.error'))

  const writable = () => settings()?.mounts.filter((mount) => mount.mode === 'readwrite' && mount.state === 'ready' && !mount.saveError) ?? []
  const defaultAvailable = () => writable().some((mount) => mount.id === (settings()?.activeOutputMount ?? settings()?.outputMount))
  const options = () => {
    const mounts = writable().map((mount) => ({ id: mount.id, value: mount.id, label: mount.id }))
    return defaultAvailable() ? [{ id: '', value: '', label: message('mountWidget.default') }, ...mounts] : mounts
  }
  const available = () => selected() === '' ? defaultAvailable() : writable().some((mount) => mount.id === selected())
  const unavailable = () => settings() !== undefined && !available()
  const changed = () => selected() !== opened
  props.editor.bindClickAway?.(props.close)
  onCleanup(() => { props.editor.bindClickAway?.(undefined) })

  return <div ref={props.bindPopover} class="widget-editor floating-surface widget-editor-popover" data-testid="mount-widget-editor" data-mounts={settings() ? 'ready' : error() ? 'error' : 'loading'} role="dialog" aria-label={message('mountWidget.title')}>
    <props.header label={message('mountWidget.title')} />
    <Show when={!settings() && !error()}><ProductNotice tone="status">{message('mountWidget.loading')}</ProductNotice></Show>
    <Show when={error()}>{(detail) => <ProductPanelMessage tone="error" message={detail()} />}</Show>
    <ProductField controlId="mount-widget-choice" label={message('mountWidget.saveTo')} layout="compact"
      message={unavailable() ? message('mountWidget.unavailable') : undefined}>
      <ProductSelect id="mount-widget-choice" testId="mount-widget-choice" ariaLabel={message('mountWidget.saveTo')}
        ariaDescribedBy={unavailable() ? productFieldIds('mount-widget-choice').message : undefined}
        selectedId={selected()} selectedLabel={selected() || message('mountWidget.default')} options={options()} onSelect={(option) => setSelected(option.value)} />
    </ProductField>
    <ProductActionFooter>
      <ProductButton type="button" onClick={props.close}>{message('common.cancel')}</ProductButton>
      <Show when={changed() && available()}>
        <ProductButton type="button" variant="primary" data-testid="mount-widget-apply" aria-busy={props.commitPending()} onClick={() => props.commitValue(selected() === '' ? null : selected())}>{message('common.apply')}</ProductButton>
      </Show>
    </ProductActionFooter>
  </div>
}

export const MountWidgetEditor: Component<WidgetEditorProps> = (props) => <WidgetEditorController {...props} implementation={MountImplementation} />
