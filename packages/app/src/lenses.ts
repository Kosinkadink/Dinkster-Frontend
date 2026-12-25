import type { LucideIcon } from 'lucide-solid'
import Check from 'lucide-solid/icons/check'
import PanelTop from 'lucide-solid/icons/panel-top'
import SquareCheck from 'lucide-solid/icons/square-check'
import { type DataPanelRow, type SceneNode } from '@dinkster/canvas'
import { dataPanelForNode, nodeResultFor, type DataLensContext, type NodeResult } from './data-lens.js'

/** Presentation-only canvas lens extension point. */
export interface LensDefinition {
  readonly id: string
  readonly label: string
  readonly icon: LucideIcon
  /** The key that turns the lens on and off, shown beside its name in the menu. */
  readonly shortcut?: string
  readonly widgetRowAffordance?: boolean
  readonly previewSurfaceAffordance?: boolean
  readonly nodeBodyContent?: (node: SceneNode, context: DataLensContext) => readonly DataPanelRow[] | null
  /** The mark a node's header shows for how it took part in the run. */
  readonly nodeResult?: (node: SceneNode, context: DataLensContext) => NodeResult | undefined
}

export class LensRegistry {
  private readonly definitions = new Map<string, LensDefinition>()

  constructor(readonly defaultId = 'standard') {}

  register(definition: LensDefinition): () => void {
    if (this.definitions.has(definition.id)) throw new Error(`lens '${definition.id}' already registered`)
    this.definitions.set(definition.id, definition)
    return () => this.definitions.delete(definition.id)
  }

  list(): readonly LensDefinition[] { return [...this.definitions.values()] }
  get(id: string): LensDefinition | undefined { return this.definitions.get(id) }
  resolve(id: string | undefined): LensDefinition {
    const lens = this.definitions.get(id ?? this.defaultId) ?? this.definitions.get(this.defaultId)
    if (!lens) throw new Error(`default lens '${this.defaultId}' is not registered`)
    return lens
  }
}

export function createCoreLensRegistry(): LensRegistry {
  const registry = new LensRegistry()
  registry.register({ id: 'standard', label: 'Standard', icon: PanelTop })
  registry.register({ id: 'data', label: 'Results', icon: Check, shortcut: 'D', nodeBodyContent: dataPanelForNode, nodeResult: nodeResultFor })
  registry.register({
    id: 'exposure',
    label: 'App inputs',
    icon: SquareCheck,
    widgetRowAffordance: true,
    previewSurfaceAffordance: true,
  })
  return registry
}
