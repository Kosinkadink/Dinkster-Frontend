import type { Component } from 'solid-js'
import { ScalarWidgetEditor } from './editors/ScalarWidgetEditor.js'
import { coreEditorFor } from './editors/widget-editors.js'
import { InRowListImplementation } from './editors/InRowListEditor.js'
import {
  WidgetEditorController,
  type WidgetEditorProps,
} from './WidgetEditorController.js'

export * from './WidgetEditorController.js'
export {
  mediaAcceptsFile,
  unresolvedAssetBasename,
} from './editors/AssetWidgetEditor.js'
export { isInNodeTextEditor } from './editors/ScalarWidgetEditor.js'

export function WidgetEditor(props: WidgetEditorProps) {
  if (props.ed.hostUi !== undefined) {
    return <WidgetEditorController {...props} />
  }
  if (props.ed.viewId === 'core.mount') {
    return <WidgetEditorController {...props} implementation={InRowListImplementation} />
  }
  const registry = props.app.widgetRegistryForTab?.(props.ed.tab) ?? props.app.widgetRegistry
  const registered = registry?.editorFor?.(props.ed.spec?.widgetType ?? '') ?? coreEditorFor(props.ed.spec?.widgetType ?? '')
  const Editor = (typeof registered === 'function' ? registered : ScalarWidgetEditor) as Component<WidgetEditorProps>
  return <Editor {...props} />
}
