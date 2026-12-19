import type { WidgetRegistry } from '@dinkster/core'
import { AssetWidgetEditor } from './AssetWidgetEditor.js'
import { BoundingBoxWidgetEditor } from './BoundingBoxWidgetEditor.js'
import { ColorWidgetEditor } from './ColorWidgetEditor.js'
import { ComboWidgetEditor } from './ComboWidgetEditor.js'
import { MultiComboWidgetEditor } from './MultiComboWidgetEditor.js'
import { MarkdownWidgetEditor } from './MarkdownWidgetEditor.js'
import { PainterWidgetEditor } from './PainterWidgetEditor.js'
import { ScalarWidgetEditor } from './ScalarWidgetEditor.js'
import type { EditAmender } from './edit-amenders.js'
import { regionsAmender } from '../regions-edit.js'

const coreWidgetEditors = new Map<string, unknown>([
  ['INT', ScalarWidgetEditor],
  ['FLOAT', ScalarWidgetEditor],
  ['STRING', ScalarWidgetEditor],
  ['MARKDOWN', MarkdownWidgetEditor],
  ['LIST', ScalarWidgetEditor],
  ['COLOR', ColorWidgetEditor],
  ['COMBO', ComboWidgetEditor],
  ['MULTI_COMBO', MultiComboWidgetEditor],
  ['ASSET', AssetWidgetEditor],
  ['BOUNDING_BOX', BoundingBoxWidgetEditor],
  ['PAINTER', PainterWidgetEditor],
])

export const coreEditorFor = (widgetType: string): unknown => coreWidgetEditors.get(widgetType)

const editAmenders = new Map<string, EditAmender>([['REGIONS', regionsAmender]])

/** What an editor kind adds to an edit that touches its parts, if it adds anything. */
export const editAmenderFor = (widgetType: string): EditAmender | undefined => editAmenders.get(widgetType)
export const hasEditAmenders = (): boolean => editAmenders.size > 0

/** Register what an editor kind adds to an edit that touches its parts. */
export function registerEditAmender(widgetType: string, amender: EditAmender): () => void {
  if (editAmenders.has(widgetType)) throw new Error(`edit amender already registered for ${widgetType}`)
  editAmenders.set(widgetType, amender)
  return () => { if (editAmenders.get(widgetType) === amender) editAmenders.delete(widgetType) }
}

export function registerCoreWidgetEditors(registry: WidgetRegistry): void {
  for (const [widgetType, editor] of coreWidgetEditors) registry.registerEditor(widgetType, editor)
}
