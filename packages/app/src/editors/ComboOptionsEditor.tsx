import { createSignal, onCleanup } from 'solid-js'
import { Check, X } from 'lucide-solid'
import type { CommandInvocation } from '@dinkster/core'
import { ProductTextListEditor, ProductScrollbar } from '@dinkster/ui'
import { ProductActionFooter } from '../ProductForm.js'
import { ProductButton } from '../ProductControls.js'
import { useAppMessage } from '../locale.js'
import { withMaterializeFrames, type WidgetEditorImplementationProps } from '../WidgetEditorController.js'

export function ComboOptionsEditor(props: WidgetEditorImplementationProps & {
  readonly options: readonly string[]
  readonly onReturn: (options?: readonly string[]) => void
}) {
  const ed = props.editor.ed
  const message = useAppMessage()
  const [draft, setDraft] = createSignal(props.options)
  const cancel = () => { if (!props.commitPending()) props.onReturn() }
  props.editor.bindClickAway?.(cancel)
  onCleanup(() => props.editor.bindClickAway?.(undefined))
  const done = async () => {
    if (ed.target.kind !== 'input' || ed.target.optionsTarget === undefined || props.commitPending()) return
    const options = [...new Set(draft().filter((value) => value !== ''))]
    const target = ed.target.optionsTarget
    const owner = target.owner ?? { graphId: ed.graphId, nodeId: ed.target.nodeId, construct: target.construct }
    const previousAnchor = ed.anchorSpec
    // The options change the row's spec, but this editor must return to its list.
    ed.anchorSpec = { ...ed.spec!, options: { ...ed.spec!.options, options } }
    const accepted = await props.commitCommand(withMaterializeFrames(owner.graphId, owner.nodeId, target.materialize ?? ed.target.materialize, {
      command: 'dynamic.setOptions', params: { ...owner, options },
    } as CommandInvocation), false)
    if (accepted) props.onReturn(options)
    else if (previousAnchor === undefined) delete ed.anchorSpec
    else ed.anchorSpec = previousAnchor
  }
  return <div ref={(element) => {
    props.bindPopover(element)
    queueMicrotask(() => element.querySelector('input')?.focus())
  }} class="widget-editor floating-surface widget-editor-popover combo-authoring" data-testid="combo-authoring" data-editor-target={ed.target.kind} data-editor-surface="choice-options" role="dialog" aria-label={message('choiceList.editLabel', { label: ed.label })} onKeyDown={(event) => {
    if (event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    cancel()
  }}>
    <props.header />
    <ProductTextListEditor initialValues={props.options} label={message('choiceList.options', { label: ed.label })} addLabel={message('comboAuthoring.add')} fieldLabel={(index) => message('comboAuthoring.option', { number: index + 1 })} moveLabel={(label) => message('comboAuthoring.move', { label })} removeLabel={(label) => message('choiceList.remove', { label })} onChange={setDraft} disabled={props.commitPending()} />
    <ProductActionFooter><ProductButton icon={X} data-testid="combo-menu-cancel" disabled={props.commitPending()} onClick={cancel}>{message('comboAuthoring.cancel')}</ProductButton><ProductButton icon={Check} variant="primary" data-testid="combo-menu-apply" aria-busy={props.commitPending()} onClick={() => void done()}>{message('comboAuthoring.done')}</ProductButton></ProductActionFooter>
    <ProductScrollbar inside />
  </div>
}
