import { jsonSameValue, occurrenceWalker, type Json } from '@dinkster/core'
import type { EditAmender } from './editors/edit-amenders.js'
import { regionsInput } from './edited-regions.js'
import { openEditorPicture, readEditorRegions } from './in-node-editor-source.js'
import { applyMediaEdits, mediaBeforeRun } from './media-before-run.js'

/** The regions editor captures what its picture shows in the switch edit, even when it is folded. */
export const regionsAmender: EditAmender = {
  changedMessage: 'inNodeRegions.editChanged',
  failedMessage: 'inNodeRegions.readFailed',
  amend({ app, tab, target, document, node, after, defaults, activeInputs, editor }) {
    const { reads, writes } = editor.parts, keep = reads['keep'], state = writes['regions'], baseline = writes['last_incoming']
    if (!keep || !state || !baseline || jsonSameValue(node.values[keep] ?? defaults[keep], after.values[keep] ?? defaults[keep])) return
    return (async () => {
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
    })()
  },
}
