import { asNodeId, buildGraphConnectivity, defaultValuesOf, diag, elabInputsOf, elaborateInterface, t, valueKeyOf,
  type CommandInvocation, type Diagnostic, type ElaboratedInterface, type Json, type JsonObject, type NodeData,
  type NodeSchema, type WorkflowDocument } from '@dinkster/core'
import { currentGraphId, viewInstancePath, type AppState, type Tab } from '../app-state.js'
import { editAmenderFor, hasEditAmenders } from './widget-editors.js'

/** One node an edit changes, as the viewed occurrence shows it. */
export interface EditAmendTarget {
  readonly graphId: string
  readonly nodeId: string
  readonly instancePath: readonly string[]
}

/** What an editor is told about an edit that changes values on its node. */
export interface EditAmendContext {
  readonly app: AppState
  readonly tab: Tab
  readonly target: EditAmendTarget
  /** The document before the edit, and the node in it. */
  readonly document: WorkflowDocument
  readonly node: NodeData
  /** The node as the edit leaves it. */
  readonly after: NodeData
  readonly schema: NodeSchema
  readonly editor: Extract<ElaboratedInterface['items'][number], { kind: 'editor' }>
  readonly defaults: Readonly<Record<string, Json>>
  /** Value keys of the inputs the node shows before the edit. */
  readonly activeInputs: ReadonlySet<string>
}

/**
 * An editor kind that adds its own command to an edit touching its parts,
 * such as the regions editor capturing the boxes it shows when its switch
 * changes. The command joins the edit in one undo step.
 */
export interface EditAmender {
  /** The command to add, or undefined when this edit leaves the editor alone. */
  amend(context: EditAmendContext): Promise<CommandInvocation> | undefined
  /** Locale keys for the sentence shown when the workflow changed meanwhile, or the command could not be worked out. */
  readonly changedMessage: string
  readonly failedMessage: string
}

// The editor widget types a schema declares, read once per schema.
const editorTypes = new WeakMap<NodeSchema, readonly string[]>()
function declaredEditorTypes(schema: NodeSchema): readonly string[] {
  let found = editorTypes.get(schema)
  if (found === undefined) {
    const types = new Set<string>()
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) { for (const item of value) visit(item); return }
      if (value === null || typeof value !== 'object') return
      const row = value as Record<string, unknown>
      const type: unknown = (row['widget'] as { widgetType?: unknown } | undefined)?.widgetType
      if (row['kind'] === 'editor' && typeof type === 'string') types.add(type)
      for (const child of Object.values(row)) visit(child)
    }
    visit(schema.body)
    found = [...types]
    editorTypes.set(schema, found)
  }
  return found
}

export type EditAmendOutcome =
  | { readonly ok: true; readonly invocation: CommandInvocation }
  | { readonly ok: false; readonly diagnostic: Diagnostic }

/**
 * The edit with what the editors on the nodes it changes add, or undefined
 * when none of them adds anything. A node whose schema declares no editor
 * with a registered amender costs one cached lookup.
 */
export function amendEdit(app: AppState, tab: Tab, invocation: CommandInvocation): Promise<EditAmendOutcome> | undefined {
  const registry = app.registryForTab(tab)
  if (registry === undefined || !hasEditAmenders()) return
  const document = tab.store.doc
  const targets = new Map<string, EditAmendTarget & { readonly schema: NodeSchema }>()
  const visit = (command: CommandInvocation) => {
    const params = command.params as JsonObject
    if (command.command === 'batch' && Array.isArray(params?.['invocations'])) {
      for (const child of params['invocations']) visit(child as unknown as CommandInvocation)
    } else if (['node.setValue', 'node.setValues'].includes(command.command)
      && typeof params?.['graphId'] === 'string' && typeof params['nodeId'] === 'string') {
      const node = document.graphs[params['graphId']]?.nodes[params['nodeId']]
      const schema = node && registry.resolve(node.type)
      if (!schema || !declaredEditorTypes(schema).some((type) => editAmenderFor(type) !== undefined)) return
      // A command names a definition's node; the viewed occurrence is the one
      // whose picture the edit shows when it is the viewed graph.
      const instancePath = params['graphId'] === currentGraphId(tab) ? viewInstancePath(tab) ?? [] : []
      const target = { graphId: params['graphId'], nodeId: params['nodeId'], instancePath }
      targets.set(JSON.stringify(target), { ...target, schema })
    }
  }
  visit(invocation)
  if (!targets.size) return
  const prepared = tab.store.prepareDispatch?.(invocation)
  if (!prepared?.ok) return
  const pending: { readonly amender: EditAmender; readonly command: Promise<CommandInvocation> }[] = []
  for (const { schema, ...target } of targets.values()) {
    const graph = document.graphs[target.graphId], node = graph?.nodes[target.nodeId]
    const after = prepared.document.graphs[target.graphId]?.nodes[target.nodeId]
    if (!graph || !node || !after) continue
    const defaults = defaultValuesOf(schema) as Readonly<Record<string, Json>>
    const elaborated = elaborateInterface(schema, node, buildGraphConnectivity(graph)(asNodeId(node.id)))
    const activeInputs = new Set(elabInputsOf(elaborated).map(valueKeyOf))
    for (const editor of elaborated.items) {
      if (editor.kind !== 'editor') continue
      const amender = editAmenderFor(editor.widget.widgetType)
      const command = amender?.amend({ app, tab, target, document, node, after, schema, editor, defaults, activeInputs })
      if (amender && command) pending.push({ amender, command })
    }
  }
  if (!pending.length) return
  return Promise.all(pending.map(({ amender, command }) => command.catch(() => {
    throw diag('error', 'command', 'edit.amendFailed', t(amender.failedMessage))
  }))).then((commands): EditAmendOutcome => tab.store.doc !== document
    ? { ok: false, diagnostic: diag('error', 'command', 'edit.amendChanged', t(pending[0]!.amender.changedMessage)) }
    : { ok: true, invocation: {
      command: 'batch', params: { invocations: [invocation, ...commands] as unknown as Json },
      ...(invocation.historyGroup === undefined ? {} : { historyGroup: invocation.historyGroup }),
    } }, (diagnostic: Diagnostic) => ({ ok: false, diagnostic }))
}
