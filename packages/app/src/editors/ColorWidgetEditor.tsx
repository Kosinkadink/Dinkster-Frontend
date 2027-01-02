import { CanvasColorPicker, ProductScrollbar, productGeometry } from '@dinkster/ui'
import { colorKind, hexToHsv, hsvToHex, intKind, integerColorHex } from '@dinkster/widgets'
import Check from 'lucide-solid/icons/check'
import X from 'lucide-solid/icons/x'
import { createSignal, onCleanup, type Component } from 'solid-js'
import { Icon } from '../Icon.js'
import { ProductButton, ProductTextInput } from '../ProductControls.js'
import { InRowColorImplementation } from './InRowColorEditor.js'
import { editorColorImage } from './color-image-source.js'
import { ProductActionFooter, ProductField, productFieldIds } from '../ProductForm.js'
import { useAppMessage } from '../locale.js'
import {
  WidgetEditorController,
  type WidgetEditorImplementationProps,
  type WidgetEditorProps,
} from '../WidgetEditorController.js'

const ColorImplementation: Component<WidgetEditorImplementationProps> = (props) => {
  const message = useAppMessage()
  const ed = props.editor.ed
  const imageSource = editorColorImage(props.editor)
  const integer = ed.spec?.widgetType === intKind.type
  const initial = integer
    ? integerColorHex(ed.initial) ?? String(ed.initial ?? ed.spec?.default ?? 0)
    : typeof ed.initial === 'string'
      ? ed.initial
      : typeof ed.spec?.default === 'string'
        ? ed.spec.default
        : '#ffffff'
  const [text, setText] = createSignal(initial)
  const [hue, setHue] = createSignal(hexToHsv(initial)?.h ?? 0)
  const [error, setError] = createSignal<string | undefined>()
  const fieldIds = productFieldIds('color-editor-value')

  const commit = (): void => {
    if (ed.spec === undefined) return
    if (integer && !/^#[0-9a-f]{6}$/i.test(text())) {
      setError(message('widgetEditor.rgbColorRequired'))
      return
    }
    const value = integer ? Number.parseInt(text().slice(1), 16) : text()
    const diagnostics = integer ? intKind.validate(value as number, ed.spec) : colorKind.validate(value as string, ed.spec)
    if (diagnostics.length > 0) {
      setError(diagnostics[0]!.message)
      return
    }
    props.commitValue(value)
  }
  const pick = (h: number, s: number, v: number): void => {
    setHue(h)
    setText(hsvToHex(h, s, v, integer ? '' : hexToHsv(text()) ? text() : initial))
    setError(undefined)
  }
  const clickAway = (): void => {
    if (text() === initial || ed.spec === undefined) {
      props.close()
      return
    }
    commit()
  }
  props.editor.bindClickAway?.(clickAway)
  onCleanup(() => props.editor.bindClickAway?.(undefined))

  return <div ref={props.bindPopover} class="widget-editor floating-surface widget-editor-popover color-editor" data-testid="color-editor" data-editor-surface="popover" role="dialog" aria-label={message('widgetEditor.editTyped', { label: ed.label, type: colorKind.type })} use:productGeometry={props.popoverStyle}>
    <props.header type={colorKind.type} />
    <div data-editor-interactive>
      <CanvasColorPicker imageSource={imageSource()} disabled={props.commitPending()} point={{ ...(hexToHsv(text()) ?? { s: 0, v: 1 }), h: hue(), a: 255 }} opacity={false} hex={hsvToHex} swatches={[]} onPick={(point) => pick(point.h, point.s, point.v)} />
    </div>
    <ProductField controlId="color-editor-value" label={message('widgetEditor.colorValue')} layout="compact" message={error()} messageTestId="color-error" invalid={error() !== undefined}>
      <ProductTextInput id="color-editor-value" spellcheck={false} data-testid="color-text" aria-labelledby={fieldIds.label} aria-describedby={error() === undefined ? undefined : fieldIds.message} aria-invalid={error() === undefined ? undefined : 'true'} value={text()} ref={(el) => queueMicrotask(() => { el.focus(); el.select() })} onInput={(event) => { setText(event.currentTarget.value); setError(undefined) }} onKeyDown={(event) => { if (event.key === 'Enter') { if (event.isComposing) return; event.preventDefault(); commit() } }} />
    </ProductField>
    <ProductActionFooter>
      <ProductButton size="compact" onPointerDown={(event) => event.preventDefault()} onClick={props.close}><Icon icon={X} /> {message('common.cancel')}</ProductButton>
      <ProductButton size="compact" variant="accent" onPointerDown={(event) => event.preventDefault()} onClick={commit}><Icon icon={Check} /> {message('widgetEditor.commit')}</ProductButton>
    </ProductActionFooter>
    <ProductScrollbar inside />
  </div>
}

export const ColorWidgetEditor: Component<WidgetEditorProps> = (props) => (
  <WidgetEditorController {...props} implementation={props.ed.inRow === undefined ? ColorImplementation : InRowColorImplementation} />
)
