import { assetMultiSelect, fileRowLiteralType, jsonSameValue, widgetValueOf, type Json, type WorkflowDocument } from '@dinkster/core'
import type { LayoutRow } from '@dinkster/canvas'
import type { Tab } from './app-state.js'
import type { WidgetEditorState } from './WidgetEditor.js'

/** The scene-node shape the anchor check reads. */
export interface WidgetEditorAnchorNode {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly layout: { readonly width: number; readonly rows: readonly LayoutRow[] }
}

/** True across an unchanged session or an equivalent session replacement. */
export function tabDocumentUnchanged(owner: Tab, ownerRevision: number | undefined, current: Tab): boolean {
  if (owner.id !== current.id) return false
  return owner === current
    ? ownerRevision === current.store.revision
    : ownerRevision === owner.store.revision && JSON.stringify(owner.store.doc) === JSON.stringify(current.store.doc)
}

/** Match the writable row contract without requiring its screen position to stay fixed. */
export function widgetEditorTarget(
  ed: WidgetEditorState,
  nodes: readonly WidgetEditorAnchorNode[],
): { readonly node: WidgetEditorAnchorNode; readonly row: Extract<LayoutRow, { kind: 'widget' }> } | undefined {
  const target = ed.target
  if (target.kind !== 'input') return undefined
  const node = nodes.find((item) => item.id === target.nodeId)
  const row = node?.layout.rows.find((item) => item.kind === 'widget' &&
    JSON.stringify(item.parts ?? null) === JSON.stringify(target.parts ?? null) &&
    (item.valueKey === target.valueKey || (item.editor === true && item.viewId === ed.viewId)))
  if (node === undefined || row?.kind !== 'widget' || row.readOnly || row.disabled) return undefined
  // Completion answers change the offered text, never the row's write contract.
  const contract = (spec: unknown): string | undefined => JSON.stringify(spec, (key, value) => key === 'completionSources' ? undefined : value)
  const sameContract = contract(row.spec) === contract(ed.anchorSpec ?? ed.spec) &&
    JSON.stringify(fileRowLiteralType(row)) === JSON.stringify(ed.declaredType) &&
    JSON.stringify(row.familyOwner ?? null) === JSON.stringify(target.familyOwner ?? null) &&
    JSON.stringify(row.materialize ?? null) === JSON.stringify(target.materialize ?? null) &&
    JSON.stringify(row.selector ?? null) === JSON.stringify(target.selector ?? null) &&
    JSON.stringify(row.sourceFilename ?? null) === JSON.stringify(ed.sourceFilename ?? null)
  return sameContract ? { node, row } : undefined
}

/**
 * Whether an open editor's input row still exists with the same write
 * contract in a rebuilt scene. Rows match on valueKey (the persisted key
 * editors read and write), not inputId: dynamic rows elaborate the two
 * differently. An editor row matches its view and named parts instead of
 * the input it writes. Multiline STRING input drafts survive document changes and
 * reconcile at commit. A field open in its row follows that row through
 * geometry changes. ASSET staging can also survive document changes, but its
 * multi-select decision must remain stable. Other drafts require an
 * unchanged document.
 */
export function widgetEditorAnchorAlive(
  ed: WidgetEditorState | undefined,
  nodes: readonly WidgetEditorAnchorNode[],
  tabId: string,
  graphId: string,
  currentMergeableTypes: readonly string[] | undefined,
  documentUnchanged = false,
): boolean {
  if (ed === undefined) return false
  if (ed.tab.id !== tabId || ed.graphId !== graphId) return false
  const target = ed.target
  if (target.kind === 'local') return true
  const matched = widgetEditorTarget(ed, nodes)
  if (matched === undefined) return false
  const { row } = matched
  if (ed.inRow !== undefined) {
    // A selector's choice lives on its row, not in the node's values, so a
    // change from elsewhere shows here.
    if (target.selector !== undefined && !jsonSameValue((row.derivedValue ?? null) as Json, (ed.initial ?? null) as Json)) return false
    return true
  }
  if (ed.multiline && widgetValueOf(ed.spec) === 'text') return true
  if (ed.contentCurrent !== undefined) return ed.contentCurrent()
  if (ed.filePicker !== true) return documentUnchanged
  const multiAtOpen = ed.declaredType !== undefined && assetMultiSelect(ed.declaredType, ed.mergeableTypes)
  const multiNow = row.type !== undefined && assetMultiSelect(fileRowLiteralType(row), currentMergeableTypes)
  return multiAtOpen === multiNow
}

/**
 * A field open in its row closes when something else changes its own stored
 * value, such as a seed advancing when a run ends; other editors and other
 * changes are not affected.
 */
export function inRowValueKept(ed: WidgetEditorState | undefined, doc: WorkflowDocument): boolean {
  if (ed?.inRow === undefined) return true
  // Checked lists have no draft: they follow committed values, including undo.
  if (ed.viewId === 'core.multiSelect') return true
  const target = ed.target
  // A press's list or form row stores nothing in the document.
  if (target.kind !== 'input') return true
  const stored = doc.graphs[target.familyOwner?.graphId ?? ed.graphId]?.nodes[target.familyOwner?.nodeId ?? target.nodeId]
    ?.values[target.familyOwner?.valueKey ?? target.valueKey]
  return jsonSameValue((stored ?? null) as Json, ed.inRow.storedAtOpen)
}
