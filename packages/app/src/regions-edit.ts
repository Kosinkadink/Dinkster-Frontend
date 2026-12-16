import { asNodeId, buildGraphConnectivity, defaultValuesOf, elabInputsOf, elaborateInterface, jsonSameValue, occurrenceWalker, valueKeyOf,
  type CommandInvocation, type Json, type JsonObject } from '@dinkster/core'
import { currentGraphId, viewInstancePath, type AppState, type Tab } from './app-state.js'
import { regionsInput } from './edited-regions.js'
import { openEditorPicture, readEditorRegions } from './in-node-editor-source.js'
import { applyMediaEdits, mediaBeforeRun } from './media-before-run.js'

/** Capture what the regions picture shows in the switch edit, even when it is folded. */
export function regionsSwitchEdit(app: AppState, tab: Tab, invocation: CommandInvocation): Promise<CommandInvocation | undefined> | undefined {
  const targets = new Map<string, { graphId: string; nodeId: string; instancePath: readonly string[] }>()
  const visit = (command: CommandInvocation) => {
    const params = command.params as JsonObject
    if (command.command === 'batch' && Array.isArray(params?.['invocations'])) {
      for (const child of params['invocations']) visit(child as unknown as CommandInvocation)
    } else if (['node.setValue', 'node.setValues'].includes(command.command)
      && typeof params?.['graphId'] === 'string' && typeof params['nodeId'] === 'string') {
      // A command names a definition's node; the viewed occurrence is the one
      // whose picture the edit shows when it is the viewed graph.
      const instancePath = params['graphId'] === currentGraphId(tab) ? viewInstancePath(tab) ?? [] : []
      const target = { graphId: params['graphId'], nodeId: params['nodeId'], instancePath }
      targets.set(JSON.stringify(target), target)
    }
  }
  visit(invocation)
  if (!targets.size) return
  const document = tab.store.doc, prepared = tab.store.prepareDispatch?.(invocation)
  if (!prepared?.ok) return
  const captures: (() => Promise<CommandInvocation>)[] = []
  for (const target of targets.values()) {
    const graph = document.graphs[target.graphId], node = graph?.nodes[target.nodeId]
    const schema = node && app.registryForTab(tab)?.resolve(node.type)
    const after = prepared.document.graphs[target.graphId]?.nodes[target.nodeId]
    if (!graph || !node || !schema || !after) continue
    const defaults = defaultValuesOf(schema) as Readonly<Record<string, Json>>
    const elaborated = elaborateInterface(schema, node, buildGraphConnectivity(graph)(asNodeId(node.id)))
    const activeInputs = new Set(elabInputsOf(elaborated).map(valueKeyOf))
    for (const item of elaborated.items) {
      if (item.kind !== 'editor' || item.widget.widgetType !== 'REGIONS') continue
      const { reads, writes } = item.parts, keep = reads['keep'], state = writes['regions'], baseline = writes['last_incoming']
      if (!keep || !state || !baseline || jsonSameValue(node.values[keep] ?? defaults[keep], after.values[keep] ?? defaults[keep])) continue
      captures.push(async () => {
        const controller = new AbortController(), signal = controller.signal
        try {
          const incoming = reads['incoming'] ? await readEditorRegions(app, tab, { ...target, inputId: reads['incoming'] }, signal) : undefined
          const field = (part: string) => { const key = reads[part] ?? writes[part]; return key ? node.values[key] ?? defaults[key] : undefined }
          const fromImage = reads['image'] !== undefined && activeInputs.has(reads['image'])
          const source = fromImage ? mediaBeforeRun(occurrenceWalker(document, app.registryForTab(tab)!.resolve), { ...target, inputId: reads['image']! }) : undefined
          const facts = app.backendForTab(tab).fileFacts
          if (source) await facts.ensure(source.asset.digest)
          const known = source && facts.read(source.asset.digest)
          const edited = source && known?.width && known.height ? applyMediaEdits({ ...known, width: known.width, height: known.height }, source.edits, source.rendition === 'video') : undefined
          const image = fromImage && !source
            ? await openEditorPicture(app, tab, { ...target, inputId: reads['image']! }, signal) : undefined
          const media = typeof edited === 'object' ? edited : image?.media
          const width = fromImage ? media?.width : field('frame_width')
          const height = fromImage ? media?.height : field('frame_height')
          const frame = typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0 ? { width, height } : undefined
          const incomingValue = incoming === undefined || !frame ? undefined : regionsInput(incoming, frame)
          const old = node.values[state] ?? defaults[state]
          const deferred = node.values[baseline] === null && writes['follow_run'] !== undefined
            && node.values[writes['follow_run']] === (app.executionForTab(tab)?.key ?? '')
          const shown = !deferred && (node.values[keep] ?? defaults[keep]) !== true && incomingValue !== undefined
            && !jsonSameValue(incomingValue, node.values[baseline]) ? incomingValue : frame ? regionsInput(old, frame) : old
          const values: Record<string, Json> = { [state]: shown ?? null,
            [baseline]: after.values[keep] === true ? incomingValue ?? null : null }
          if (writes['follow_run']) values[writes['follow_run']] = after.values[keep] === true ? '' : app.executionForTab(tab)?.key ?? ''
          return { command: 'node.setValues', params: { ...target, values } }
        } finally { controller.abort() }
      })
    }
  }
  if (!captures.length) return
  return Promise.all(captures.map((capture) => capture())).then((commands) => tab.store.doc !== document ? undefined : {
    command: 'batch', params: { invocations: [invocation, ...commands] as unknown as Json },
    ...(invocation.historyGroup === undefined ? {} : { historyGroup: invocation.historyGroup }),
  })
}
