import { canonicalTypeIdOf } from '@dinkster/core'
import { sceneEndId, type Scene } from '@dinkster/canvas'

/** Only wires crossing the selection constrain its replacement, not its internal work. */
export function replacementSearchRequirements(scene: Pick<Scene, 'links'>, selection: ReadonlySet<string>): {
  readonly initialInputTypes: readonly string[]
  readonly initialOutputTypes: readonly string[]
} {
  const inputs = new Set<string>()
  const outputs = new Set<string>()
  for (const link of scene.links) {
    const fromSelected = selection.has(sceneEndId(link.from))
    const toSelected = selection.has(sceneEndId(link.to))
    if (fromSelected === toSelected) continue
    const type = toSelected ? link.fromType : link.toType
    const id = type === undefined ? undefined : canonicalTypeIdOf(type)
    if (id !== undefined) (toSelected ? inputs : outputs).add(id)
  }
  return { initialInputTypes: [...inputs], initialOutputTypes: [...outputs] }
}
