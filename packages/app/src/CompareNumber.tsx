import { dragNumericValue, formatWidgetValue, numericStepConstraints, type WidgetSpec } from '@dinkster/core'
import { CanvasEditorNumber, CanvasSideLink, CanvasSidePart } from '@dinkster/ui'
import { floatKind, numberFieldFacts } from '@dinkster/widgets'
import { createMemo } from 'solid-js'
import { useAppMessage } from './locale.js'
import { resolveTypedNumber } from './widget-commit.js'

/** Local inspection values use the same number rules as fields without creating graph inputs. */
export function CompareNumber(props: {
  label: string
  unit?: string
  value: number
  min: number
  max: number
  step: number
  precision?: number
  initial: number
  onChange: (value: number) => void
}) {
  const message = useAppMessage()
  const spec = createMemo<WidgetSpec>(() => ({
    widgetType: floatKind.type,
    default: props.initial,
    options: { min: props.min, max: props.max, step: props.step, precision: props.precision ?? 0 },
  }))
  const resolve = (text: string) => resolveTypedNumber(text, spec(), props.value)
  const constraints = createMemo(() => numericStepConstraints(spec()))
  return <CanvasEditorNumber {...props}
    draggable={(start, distance, fast) => Number(dragNumericValue(start, distance, constraints(), fast))}
    parse={(text) => {
      const result = resolve(text)
      return result.kind === 'store' ? Number(result.value) : props.value
    }}
    side={(text, reset) => {
      const result = createMemo(() => resolve(text()))
      const reading = () => {
        const typed = result()
        return typed.kind === 'keep' ? typed.result : typed.result ?? `= ${formatWidgetValue(typed.value, spec())}`
      }
      return <CanvasSidePart result={reading()} problem={result().problem}
        facts={numberFieldFacts(spec()).map((fact) => ({
          key: message(fact.key === 'default' ? 'product.fieldDefault' : `fieldSide.${fact.key}`),
          value: fact.key === 'default' ? <CanvasSideLink onClick={() => reset(props.initial)}>{fact.text}</CanvasSideLink> : fact.text,
        }))} />
    }} />
}
