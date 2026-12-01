import { For, createSignal, onMount } from 'solid-js'
import { GripVertical, Plus, X } from 'lucide-solid'
import { ProductButton, ProductIcon, ProductIconButton, ProductTextInput } from './controls.js'

/** A draft ordered list. The caller decides when to save or discard it. */
export function ProductTextListEditor(props: {
  readonly initialValues: readonly string[]
  readonly label: string
  readonly addLabel: string
  readonly fieldLabel: (index: number) => string
  readonly moveLabel: (label: string) => string
  readonly removeLabel: (label: string) => string
  readonly onChange: (values: readonly string[]) => void
  readonly disabled?: boolean
}) {
  const row = (initial: string) => {
    const [value, setValue] = createSignal(initial)
    return { value, setValue, input: undefined as HTMLInputElement | undefined, handle: undefined as HTMLButtonElement | undefined }
  }
  type Row = ReturnType<typeof row>
  const [rows, setRows] = createSignal(props.initialValues.map(row))
  const [dragged, setDragged] = createSignal<Row>()
  let list!: HTMLDivElement
  const changed = () => props.onChange(rows().map((item) => item.value()))
  const move = (item: Row, index: number) => {
    const next = rows().filter((candidate) => candidate !== item)
    next.splice(Math.max(0, Math.min(index, next.length)), 0, item)
    setRows(next)
    changed()
  }
  const add = () => {
    const next = row('')
    setRows((current) => [...current, next])
    changed()
    queueMicrotask(() => next.input?.focus())
  }
  onMount(() => rows()[0]?.input?.focus())
  return <div class="dinkster-text-list-editor" role="group" aria-label={props.label}>
    <div class="dinkster-text-list-rows" ref={list}>
      <For each={rows()}>{(item, index) => <div class="dinkster-text-list-row" data-dragging={dragged() === item ? 'true' : undefined}>
        <ProductIconButton
          ref={(element) => { item.handle = element }}
          icon={GripVertical}
          label={props.moveLabel(item.value() || props.fieldLabel(index()))}
          disabled={props.disabled}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
            event.preventDefault()
            move(item, index() + (event.key === 'ArrowUp' ? -1 : 1))
            item.handle?.focus()
          }}
          onPointerDown={(event) => {
            if (event.button !== 0 || props.disabled) return
            event.preventDefault()
            event.currentTarget.focus()
            event.currentTarget.setPointerCapture(event.pointerId)
            setDragged(item)
          }}
          onPointerMove={(event) => {
            if (dragged() !== item) return
            const elements = [...list.children] as HTMLElement[]
            const target = elements.findIndex((element) => event.clientY < element.getBoundingClientRect().bottom)
            const destination = target < 0 ? rows().length - 1 : target
            if (destination !== index()) move(item, destination)
          }}
          onPointerUp={() => setDragged(undefined)}
          onPointerCancel={() => setDragged(undefined)}
          onLostPointerCapture={() => setDragged(undefined)}
        />
        <ProductTextInput
          ref={(element) => { item.input = element }}
          aria-label={props.fieldLabel(index())}
          value={item.value()}
          disabled={props.disabled}
          onInput={(event) => { item.setValue(event.currentTarget.value); changed() }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.isComposing || index() !== rows().length - 1) return
            event.preventDefault()
            add()
          }}
        />
        <ProductIconButton icon={X} intent="remove" label={props.removeLabel(item.value() || props.fieldLabel(index()))} disabled={props.disabled} onClick={() => {
          const at = index()
          setRows((current) => current.filter((candidate) => candidate !== item))
          changed()
          queueMicrotask(() => rows()[Math.min(at, rows().length - 1)]?.input?.focus())
        }} />
      </div>}</For>
    </div>
    <div class="dinkster-text-list-add"><ProductButton intent="add" fill="quiet" disabled={props.disabled} onClick={add}><ProductIcon icon={Plus} />{props.addLabel}</ProductButton></div>
  </div>
}
