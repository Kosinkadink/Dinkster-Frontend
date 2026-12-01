import { createEffect, createSignal, Match, onCleanup, Show, Switch } from 'solid-js'
import { Portal } from 'solid-js/web'
import { buildGraphConnectivity, defaultValuesOf, elaborateInterface, elabInputsOf, valueKeyOf, type CommandInvocation, type CommandOutcome, type Json } from '@dinkster/core'
import { isCurveValue } from '@dinkster/widgets'
import { CanvasEditorSpace, ProductDialog } from '@dinkster/ui'
import { viewInstancePath, type AppState, type Tab } from './app-state.js'
import { appViewWidgetPresentation, parameterValueCommand, type ParamRow } from './app-view-rows.js'
import { AppWidgetPreview } from './AppWidgetPreview.js'
import { CAMERA_ANGLE_PARTS, CameraAngleSpace, CurveSpace, latestCurveHistogram } from './InNodeEditorSpaces.js'
import { Load3dSpace } from './InNodeLoad3dSpace.js'
import { openLoad3dSource } from './load3d-source.js'
import { ProductButton } from './ProductControls.js'
import { WidgetEditor, type WidgetEditorState } from './WidgetEditor.js'
import { withMaterializeFrames } from './widget-editor-command.js'
import { useSignal } from './solid-adapter.js'
import { useAppMessage } from './locale.js'

export const exposedModalEditor = (kind: string | undefined): boolean =>
  kind === 'PAINTER' || kind === 'BOUNDING_BOX' || kind === 'VIDEO_EDIT' || exposedEditorSpace(kind)

const exposedEditorSpace = (kind: string | undefined): boolean => kind === 'CURVE' || kind === 'CAMERA_ANGLE_VIEW' || kind === 'LOAD_3D'

export interface ExposedWidgetEditorSession {
  readonly tab: Tab
  readonly current: () => boolean
  readonly dispatchEdit?: (invocation: CommandInvocation) => CommandOutcome | Promise<CommandOutcome>
}

export function ExposedWidgetEditorField(props: {
  readonly app: AppState
  readonly row: Extract<ParamRow, { kind: 'live' }>
  readonly labelId: string
  readonly open: () => ExposedWidgetEditorSession
}) {
  const message = useAppMessage()
  let button!: HTMLButtonElement
  let layer!: HTMLDivElement
  let live = true
  let clickAway: (() => unknown) | undefined
  const tick = useSignal(props.app.backendsTick)
  const [opened, setOpened] = createSignal<ReturnType<typeof props.open> & { readonly ed: WidgetEditorState }>()
  onCleanup(() => { live = false })
  const close = () => {
    setOpened(undefined)
    queueMicrotask(() => { if (live && button.isConnected) button.focus() })
  }
  createEffect(() => {
    tick()
    const owner = opened()
    if (owner === undefined) return
    if (!owner.current()) { close(); return }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); clickAway?.() }
    }
    const outside = (event: PointerEvent) => {
      if (!layer.contains(event.target as Node) && !button.contains(event.target as Node)) clickAway?.()
    }
    document.addEventListener('keydown', key)
    document.addEventListener('pointerdown', outside, true)
    onCleanup(() => {
      document.removeEventListener('keydown', key)
      document.removeEventListener('pointerdown', outside, true)
    })
  })
  return <>
    <ProductButton ref={button} class="app-view-widget-action" type="button" aria-label={message('choiceList.editLabel', { label: props.row.label })}
      aria-describedby={props.labelId}
      aria-haspopup="dialog" aria-expanded={opened() !== undefined} data-testid="exposed-widget-editor"
      onClick={() => {
        if (opened()) { clickAway?.(); return }
        const owner = props.open()
        if (!owner.current()) return
        const row = props.row
        clickAway = exposedEditorSpace(row.spec?.widgetType) ? close : undefined
        const rect = button.getBoundingClientRect()
        setOpened({ ...owner, ed: {
          tab: owner.tab, graphId: row.entry.graphId, label: row.label,
          target: { kind: 'input', nodeId: row.entry.nodeId, valueKey: row.valueKey,
            ...(row.item.parts === undefined ? {} : { parts: row.item.parts }),
            ...(row.item.materialize === undefined ? {} : { materialize: row.item.materialize }) },
          spec: row.spec, declaredType: row.item.spec.type, initial: row.value, multiline: false,
          rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
        } })
      }}>
      <AppWidgetPreview row={props.row} registry={props.app.widgetRegistry} />
    </ProductButton>
    <Show when={opened()} keyed>{(owner) => <Portal>
      <div ref={layer} class={exposedEditorSpace(owner.ed.spec?.widgetType) ? 'dinkster-root' : 'dinkster-root palette-layer widget-popover-layer'}
        onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()} onDblClick={(event) => event.stopPropagation()}>
        <Show when={exposedEditorSpace(owner.ed.spec?.widgetType)} fallback={<WidgetEditor app={props.app} ed={owner.ed} viewport={() => ({ x: 0, y: 0, scale: 1 })}
          dispatchEdit={(invocation) => {
            if (!live || !owner.current()) return { ok: false, diagnostics: [] }
            return owner.dispatchEdit?.(invocation) ?? props.app.dispatchEditTo(owner.tab, invocation)
          }} bindClickAway={(handler) => { clickAway = handler }} onClose={close} />}>
          <ExposedEditorSpace app={props.app} row={props.row} owner={owner} close={close} />
        </Show>
      </div>
    </Portal>}</Show>
  </>
}

function ExposedEditorSpace(props: {
  readonly app: AppState
  readonly row: Extract<ParamRow, { kind: 'live' }>
  readonly owner: ExposedWidgetEditorSession
  readonly close: () => void
}) {
  const document = useSignal(props.owner.tab.store.document)
  const executions = useSignal(props.app.store.executions)
  const [sections, setSections] = createSignal<readonly string[]>([])
  const node = () => document().graphs[props.row.entry.graphId]!.nodes[props.row.entry.nodeId]!
  const connectivity = () => buildGraphConnectivity(document().graphs[props.row.entry.graphId]!)(node().id)
  const backend = props.app.backendForTab(props.owner.tab)
  const native = backend.protocol === 'dinkster' ? backend.connection : undefined
  const view = () => appViewWidgetPresentation(props.row, props.app.widgetRegistryForTab(props.owner.tab))?.view.id
  const partKey = (part: string) => props.row.item.parts?.writes[part] ?? props.row.item.parts?.reads[part]
  const partWired = (part: string) => {
    const key = partKey(part)
    return key !== undefined && connectivity().isInputConnected(key)
  }
  const dispatch = (invocation: CommandInvocation) => {
    if (!props.owner.current()) return
    void (props.owner.dispatchEdit?.(invocation) ?? props.app.dispatchEditTo(props.owner.tab, invocation))
  }
  const fields = (): Parameters<typeof CameraAngleSpace>[0]['fields'] => {
    const schema = props.app.registryForTab(props.owner.tab)?.resolve(node().type)
    const defaults = schema === undefined ? {} : defaultValuesOf(schema)
    const inputs = schema === undefined ? [] : elabInputsOf(elaborateInterface(schema, node(), connectivity()))
    return Object.fromEntries(CAMERA_ANGLE_PARTS.map((part) => {
      const key = props.row.item.parts?.writes[part]
      const wired = key !== undefined && connectivity().isInputConnected(key)
      const input = inputs.find((candidate) => valueKeyOf(candidate) === key)
      const protectedPart = input === undefined || input.readOnly || input.disabled || input.inert || input.kept !== undefined || input.derivedValue !== undefined
      const value = key === undefined || wired ? undefined : node().values[key] ?? defaults[key]
      return [part, { value: typeof value === 'number' ? value : undefined, wired: wired || protectedPart }]
    })) as Parameters<typeof CameraAngleSpace>[0]['fields']
  }
  return <ProductDialog title={props.row.label} onDismiss={props.close} testId="exposed-editor-space">
    <CanvasEditorSpace>
      <Switch>
        <Match when={view() === 'core.curve'}>
          <CurveSpace value={isCurveValue(props.row.value) ? props.row.value : undefined} options={props.row.spec?.options ?? {}}
            histogramInput={typeof props.row.spec?.options['histogram'] !== 'string' ? 'none'
              : connectivity().isInputConnected(props.row.spec.options['histogram']) ? 'wired' : 'unwired'}
            histogram={(() => { executions(); return latestCurveHistogram(props.app.executionForTab(props.owner.tab),
              viewInstancePath(props.owner.tab) ?? [], props.row.entry.nodeId, props.row.entry.inputId) })()}
            commit={(value) => dispatch(parameterValueCommand(props.row, value as unknown as Json))} />
        </Match>
        <Match when={view() === 'core.cameraAngle'}>
          <CameraAngleSpace fields={fields()} commit={(part, value) => {
            const inputId = props.row.item.parts?.writes[part]
            if (inputId === undefined || fields()[part].wired) return
            dispatch(withMaterializeFrames(props.row.entry.graphId, props.row.entry.nodeId, props.row.item.materialize,
              { command: 'node.setValue', params: { ...props.row.entry, inputId, value } }))
          }} />
        </Match>
        <Match when={view() === 'core.load3d'}>
          <Load3dSpace value={props.row.value} live onWake={() => undefined}
            captures={props.row.item.parts?.writes['state'] === undefined}
            cameraWired={partWired('camera_info')} placementWired={partWired('model_3d_info')}
            sourceKey={JSON.stringify([backend.id, ['model_file', 'model_3d'].map((part) => {
              const key = partKey(part)
              return key === undefined ? null : node().values[key] ?? null
            }), (() => { executions(); return partWired('model_3d') || partWired('model_file')
              ? props.app.executionForTab(props.owner.tab)?.key ?? null : null })()])}
            openSections={sections()} ports={{
              open: (signal) => openLoad3dSource(props.app, props.owner.tab, { ...props.row.entry, parts: props.row.item.parts }, signal),
              upload: native === undefined ? undefined : (file, signal) => native.uploadMediaAsset(file,
                { scope: 'local', kind: 'media/video', name: file.name, signal }),
              commit: (value) => dispatch(parameterValueCommand(props.row, value)),
              setSection: (id, open) => setSections((current) => open ? [...current.filter((key) => key !== id), id] : current.filter((key) => key !== id)),
            }} />
        </Match>
      </Switch>
    </CanvasEditorSpace>
  </ProductDialog>
}
