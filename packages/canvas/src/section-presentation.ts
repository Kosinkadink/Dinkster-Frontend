import { t as translate, type ElaboratedItem } from '@dinkster/core'
import type { LayoutBox } from './layout.js'

type Box = Pick<LayoutBox, 'kind' | 'id'> & { readonly parents: readonly string[]; readonly closed: boolean }
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Editors may reference ordinary formula notes by flattened id. Use their
 * evaluated text, including the declared unknown fallback, without parsing it. */
export function sectionPresentation<Row extends { output?: unknown }>(boxes: ReadonlyMap<string, Box>, items: readonly ElaboratedItem[]) {
  const sections = new Map<string, { boxes: readonly string[]; rows: Row[] }>()
  const summaries = new Map<string, string>()
  const summaryNotes = new Map<string, string>()
  const prominent = new Map<string, string | undefined>()
  for (const item of items) {
    if (item.kind !== 'editor') continue
    const { sectionPresentation, prominentNote, prominentOutput } = item.widget.options
    if (typeof prominentNote === 'string') prominent.set(prominentNote, typeof prominentOutput === 'string' ? prominentOutput : undefined)
    if (!record(sectionPresentation)) continue
    for (const [id, style] of Object.entries(sectionPresentation)) {
      const box = boxes.get(id)
      if (!record(style) || box?.kind !== 'section') continue
      if (box.closed && style['connectedPorts'] === true) sections.set(id, { boxes: [...box.parents, id], rows: [] })
      if (typeof style['summaryNote'] === 'string') {
        summaryNotes.set(style['summaryNote'], id)
        if (box.closed || style['connectedPorts'] !== true) summaries.set(id, '')
      }
    }
  }
  return {
    sections, prominent,
    summary(id: string) {
      // Layout emits one row per connected output, regardless of wire fan-out.
      const count = sections.get(id)?.rows.reduce((n, row) => row.output ? n + 1 : n, 0)
      return count ? translate('canvas.box.connectedOutputs', { count }) : summaries.get(id)
    },
    consume(id: string, text: string) {
      const section = summaryNotes.get(id)
      if (section === undefined) return false
      if (summaries.has(section)) summaries.set(section, text)
      return true
    },
    // Only cross active choice boxes, never another section or repeated member.
    ports(chain: readonly string[], closed: string) {
      const section = sections.get(closed)
      if (section && chain.slice(section.boxes.length).every(id => boxes.get(id)?.kind === 'option')) return section
    },
  }
}
