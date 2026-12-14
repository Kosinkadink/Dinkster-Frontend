import { Show, createMemo, createSignal, onCleanup } from 'solid-js'
import { schemaForEditorRole, type NodeSchema } from '@dinkster/core'
import {
  ProductFixesNotice,
  type FixesNoticeChange,
  type FixesNoticeStrings,
} from '@dinkster/ui'
import type { Adjustment, AdjustmentNotice, AppState, Tab } from './app-state.js'
import { adjustmentNoticeStatus } from './adjustment-replay.js'
import { WorkflowViewWorker } from './workflow-view-worker.js'
import { useAppMessage } from './locale.js'
import { useSignal } from './solid-adapter.js'

const targetOf = (adjustment: Adjustment) =>
  JSON.stringify([adjustment.graphId, adjustment.anchor?.occurrence?.instancePath ?? null, adjustment.nodeId])

/** The notice's words in the app's language. */
export function useFixesNoticeStrings(): () => FixesNoticeStrings {
  const message = useAppMessage()
  return () => ({
    adjusted: (count) => message('fixesNotice.adjusted', { count }),
    adjustedCompact: (count) => message('fixesNotice.count', { count }),
    undone: message('fixesNotice.undone'),
    review: message('fixesNotice.review'),
    undo: message('fixesNotice.undo'),
    redo: message('fixesNotice.redo'),
    dismiss: message('fixesNotice.dismiss'),
    refused: message('fixesNotice.refused'),
    heading: message('fixesNotice.heading'),
    summary: (changes, nodes) => message('fixesNotice.summary', { changes, nodes }),
    group: (kind, count) => message('fixesNotice.group', { kind: message(`fixesNotice.kind.${kind}`), count }),
    settings: message('fixesNotice.settings'),
  })
}

/**
 * The active workflow tab's notice of the changes the editor made by itself,
 * in the shared toast stack until it is dismissed, saved or closed.
 */
export function FixesNotice(props: { app: AppState; tab: Tab }) {
  const message = useAppMessage()
  const strings = useFixesNoticeStrings()
  const notices = useSignal(props.app.adjustmentNotices)
  const notice = () => notices().get(props.tab.id)
  const shownNotice = createMemo(() => {
    const current = notice()
    return current === undefined || current.dismissed ? undefined : current
  })
  const isShown = createMemo(() => shownNotice() !== undefined)
  const document = createMemo(() => isShown() ? useSignal(props.tab.store.document) : undefined)
  const registry = createMemo(() => isShown() ? useSignal(props.app.backendForTab(props.tab).registry) : undefined)
  const extensionRevision = useSignal(props.app.extensionRevision)
  const emptySchemaState = {
    schemas: new Map<string, NodeSchema>(),
    editorRoles: new Map<string, NodeSchema>(),
    schemasAvailable: false,
    typeAcceptance: undefined as ReturnType<NonNullable<import('@dinkster/core').SchemaResolver['typeAcceptance']>>,
  }
  const schemas = createMemo(() => {
    if (!isShown()) return emptySchemaState
    extensionRevision()
    const backend = registry()?.()
    const virtual = [...props.app.virtualNodeKinds.values()].map((kind) => kind.schema)
    const merged = new Map([...backend?.schemas ?? [], ...[...props.app.virtualNodeKinds].map(([id, kind]) => [id, kind.schema] as const)])
    const editorRoles = new Map<string, NodeSchema>()
    for (const schema of merged.values()) {
      if (schema.editorRole === undefined || editorRoles.has(schema.editorRole)) continue
      const resolved = schemaForEditorRole(virtual, schema.editorRole) ?? backend?.resolve.forEditorRole?.(schema.editorRole)
      if (resolved !== undefined) editorRoles.set(schema.editorRole, resolved)
    }
    return {
      schemas: merged,
      editorRoles,
      schemasAvailable: backend !== undefined,
      typeAcceptance: backend?.resolve.typeAcceptance?.(),
    }
  })
  const [tick, setTick] = createSignal(0)
  const worker = new WorkflowViewWorker(
    () => new Worker(new URL('./adjustment-notice-worker-entry.ts', import.meta.url), { type: 'module' }),
    adjustmentNoticeStatus, () => setTick((tick) => tick + 1))
  onCleanup(() => worker.dispose())
  let previousNotice: AdjustmentNotice | undefined
  let noticeGeneration = 0
  const state = createMemo(() => {
    const current = shownNotice()
    if (current === undefined) { worker.dispose(); return undefined }
    tick()
    const doc = document()?.() ?? props.tab.store.doc
    if (previousNotice !== current) { previousNotice = current; noticeGeneration++ }
    const result = worker.snapshot('notice', {
      document: doc, history: props.tab.store.historySnapshot(), notice: current, revision: props.tab.store.revision,
      ...schemas(),
    }, `${props.tab.id}:${noticeGeneration}:${props.tab.store.revision}`)
    return { state: result.result ?? 'ready', pending: result.pending || result.result === undefined }
  })
  const changes = createMemo((): readonly FixesNoticeChange[] =>
    (notice()?.adjustments ?? []).map((adjustment, index) => ({
      id: String(index),
      kind: adjustment.kind,
      target: targetOf(adjustment),
      node: adjustment.node,
      text: [
        ...(adjustment.kind === 'replaced' ? [message('fixesNotice.change.replaced')] : []),
        ...adjustment.details,
      ].join('\n'),
      count: adjustment.count,
    })),
  )
  const choose = (target: string) => {
    const adjustments = notice()?.adjustments.filter((candidate) => targetOf(candidate) === target) ?? []
    const adjustment = adjustments[0]
    if (adjustment?.anchor === undefined) return
    const row = adjustments.every((candidate) => candidate.rowValueKey === adjustment.rowValueKey)
      ? adjustment.rowValueKey : undefined
    props.app.activeTabId.set(props.tab.id)
    props.app.diagnosticFocus.set({ tab: props.tab, anchor: adjustment.anchor,
      ...(row === undefined ? {} : { focusRow: row }) })
  }
  return (
    <Show when={notice() !== undefined && !notice()!.dismissed && state()}>
      {(current) => (
        <div class="dinkster-toast-row" data-testid="fixes-notice">
          <ProductFixesNotice
            presentation="toast"
            changes={changes()}
            state={current().state}
            pending={current().pending}
            strings={notice()!.undone?.kept ? { ...strings(), undone: message('fixesNotice.undoneKept', { count: notice()!.undone!.kept }) } : strings()}
            reviewOpen={notice()!.reopened === true}
            onChoose={choose}
            onUndo={() => props.app.undoAdjustments(props.tab.id)}
            onRedo={() => props.app.redoAdjustments(props.tab.id)}
            onDismiss={() => props.app.dismissAdjustmentNotice(props.tab.id)}
            onSettings={() => props.app.openSettings({ category: 'automaticFixes', id: 'execution.reviewUpgrades' })}
          />
        </div>
      )}
    </Show>
  )
}
