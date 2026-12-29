import { assetTypeId, type BodyRow } from '../schema/model.js'

export const seedance26 = 'dinkster.remote.seedance26.video'
export const nanoBanana3 = 'dinkster.remote.nanobanana3.image'
export const nanoMaskResolution = '1K'
const kling45 = 'dinkster.remote.kling45.video'

/** Only these partner operations support per-play generation policy. */
export const partnerGenerationTypes: ReadonlySet<string> = new Set([
  kling45,
  seedance26,
  nanoBanana3,
])

/** The host verifies the installed encoder. Widen only the editor's matching input, never asset coercion. */
export function admitNativeReferences(nodeType: string, body: readonly BodyRow[], admission: unknown): readonly BodyRow[] {
  if (!partnerGenerationTypes.has(nodeType) || !admission || typeof admission !== 'object' || Array.isArray(admission)) return body
  return body.map(section => {
    if (section.kind !== 'section' || section.id !== 'references') return section
    return { ...section, rows: section.rows.map(row => {
      if (row.kind !== 'input' || row.type.kind !== 'asset' || row.type.element.kind !== 'concrete') return row
      const atom = row.type.element.name
      if (atom !== 'IMAGE' && atom !== 'MASK') return row
      if (!Object.hasOwn(admission, row.id) || (admission as Record<string, unknown>)[row.id] !== atom) return row
      return { ...row, type: { kind: 'union' as const, names: [atom, assetTypeId(atom)] } }
    }) }
  })
}
