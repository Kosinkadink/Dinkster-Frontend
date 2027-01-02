import { buildGraphConnectivity, elaborateInterface, elabInputsOf, type OccurrencePlace } from '@dinkster/core'
import type { ColorImageSource } from '@dinkster/ui'
import { createSignal, onCleanup, onMount } from 'solid-js'
import type { AppState, Tab } from '../app-state.js'
import { decodeRgbImage } from '../rgb-image.js'
import type { WidgetEditorProps } from '../WidgetEditorController.js'

/** Resolve the actual upstream value, never a file behind a transform or a display preview. */
export function createColorImageSource(app: AppState, tab: Tab, at: OccurrencePlace & { nodeId: string } | undefined) {
  const [image, setImage] = createSignal<ColorImageSource>()
  onMount(() => {
    const artifact = app.executionForTab(tab)?.artifact
    if (!at || !artifact || tab !== app.activeTab()) return
    const graph = tab.store.doc.graphs[at.graphId]
    const node = graph?.nodes[at.nodeId]
    const schema = node && app.registryForTab(tab)?.resolve(node.type)
    if (!graph || !node || !schema) return
    const inputs = elabInputsOf(elaborateInterface(schema, node, buildGraphConnectivity(graph)(node.id)))
      .filter(row => row.apiName && !row.inactiveOption && row.spec.type.kind === 'concrete' && row.spec.type.name === 'IMAGE')
    if (inputs.length !== 1) return
    const inputId = inputs[0]!.address.port
    const request = new AbortController()
    const principal = app.backendForTab(tab).connection.principalGeneration
    const generation = principal.get()
    let producerCurrent: (() => boolean) | undefined
    const current = () => !request.signal.aborted && app.activeTab() === tab && principal.get() === generation &&
      app.executionForTab(tab)?.artifact === artifact && (producerCurrent?.() ?? true)
    const invalidate = () => {
      if (!current()) { request.abort(); setImage(undefined) }
    }
    onCleanup(() => request.abort())
    onCleanup(tab.store.document.subscribe(invalidate))
    onCleanup(app.store.executions.subscribe(invalidate))
    onCleanup(app.overlayPins.subscribe(invalidate))
    onCleanup(app.activeTabId.subscribe(invalidate))
    onCleanup(principal.subscribe(invalidate))
    // The input resolver imports AppState, which registers the editors during startup.
    void import('../in-node-editor-source.js').then(async ({ editorInputSource }) => {
      if (!current() || tab.store.doc.graphs[at.graphId] !== graph) return
      const source = editorInputSource(app, tab, { ...at, inputId }, request.signal, () => app.compileTab(tab, artifact.scope))
      if (source?.kind !== 'producer') return
      producerCurrent = source.current
      const { query, values } = source
      const peek = await values.peek(query, { signal: request.signal })
      if (!current() || !peek.available || peek.descriptor.typeId !== 'IMAGE') return
      const info = peek.renditions.find(item => item.kind === 'png' && item.mime === 'image/png')
      if (!info) return
      setImage({ inputId, frame: 0, current, load: async signal => {
        if (!current()) return undefined
        return values.read(query, peek.descriptor, async () => {
          const result = await values.rendition(query, info.kind, {
            signal, descriptor: peek.descriptor,
            ...(info.parameters?.includes('batch') ? { batch: 0 } : {}),
            ...(info.version === undefined ? {} : { rendererVersion: info.version }),
          })
          if (!current() || signal.aborted || !result.available || result.mime !== info.mime ||
            result.fingerprint !== peek.descriptor.fingerprint || result.bytes.byteLength > 64 * 1024 * 1024) return undefined
          // Bound the original dimensions before asking the browser to decode.
          const png = new DataView(result.bytes)
          if (png.byteLength < 33 || png.getUint32(0) !== 0x89504e47 || png.getUint32(16) > 4096 || png.getUint32(20) > 4096) return undefined
          const pixels = await decodeRgbImage(new Blob([result.bytes], { type: info.mime }), signal)
          return current() && !signal.aborted ? pixels : undefined
        })
      } })
    }).catch(() => { /* An unavailable runtime value leaves manual and displayed color picking intact. */ })
  })
  return image
}

export function editorColorImage({ app, ed }: WidgetEditorProps) {
  return createColorImageSource(app, ed.tab, ed.target.kind === 'input'
    ? { nodeId: ed.target.nodeId, graphId: ed.graphId, instancePath: ed.instancePath ?? [] } : undefined)
}
