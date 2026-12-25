/**
 * Anchored single-line name prompt: the shared text popover behind the net
 * create/rename, group title, selector title, and boundary slot rename
 * actions.
 *
 * The host owns policy: what committing DOES (which command, trim/empty
 * semantics - the boundary prompt commits an empty string to CLEAR the
 * name, the others discard it) and when to force-close (tab or graph
 * navigation orphans the anchor). This component owns the input contract:
 * initial value selected on mount, Enter commits, Escape cancels, blur
 * cancels. Final acceptance closes the prompt; refusal keeps its draft.
 */

import { createSignal, onCleanup, Show } from 'solid-js'
import type { CommandOutcome } from '@dinkster/core'
import { canvasPaintTokens } from '@dinkster/canvas'
import { productGeometry } from '@dinkster/ui'
import { ProductTextInput } from './ProductControls.js'
import { ProductNotice } from './ProductForm.js'

export function NamePrompt(props: {
  x: number
  y: number
  /** Title geometry at normal zoom; pointer-anchored prompts omit it. */
  title?: { readonly width: number; readonly height: number; readonly fontSize: number; readonly scale: number; readonly fitName?: true; readonly nameAnchor?: 'source' | 'sink' }
  /** Popover testid; the input gets `${testid}-input`. */
  testid: string
  placeholder: string
  initial: string
  onCommit: (value: string) => CommandOutcome | undefined | Promise<CommandOutcome | undefined>
  onCancel: () => void
}) {
  let live = true
  onCleanup(() => { live = false })
  const [pending, setPending] = createSignal(false)
  const [refusal, setRefusal] = createSignal<string | undefined>(undefined)
  const [nameWidth, setNameWidth] = createSignal(0)
  const width = () => Math.max(props.title?.width ?? 0, nameWidth())
  const scale = () => props.title?.fitName ? props.title.scale : Math.max(1, props.title?.scale ?? 1)
  let nameContext: CanvasRenderingContext2D | null | undefined
  const measureName = (input: HTMLInputElement): void => {
    if (!props.title?.fitName) return
    const context = nameContext ??= document.createElement('canvas').getContext('2d')
    if (context === null) return
    const style = getComputedStyle(input)
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    setNameWidth(context.measureText(input.value).width + canvasPaintTokens.link.namePaddingX * 2)
  }
  const commit = async (value: string): Promise<void> => {
    if (!live || pending()) return
    setPending(true)
    setRefusal(undefined)
    try {
      const outcome = await props.onCommit(value)
      if (!live) return
      if (outcome === undefined || outcome.ok) props.onCancel()
      else setRefusal(outcome.diagnostics[0]?.message)
    } finally {
      if (live) setPending(false)
    }
  }
  return (
    <div class="net-prompt" classList={{ 'canvas-title-prompt': props.title !== undefined, 'canvas-name-prompt': props.title?.fitName === true }} data-testid={props.testid} aria-busy={pending()} use:productGeometry={{
      left: `${props.x + (props.title?.fitName ? (props.title.width - width()) * scale() *
        (props.title.nameAnchor === 'source' ? 0 : props.title.nameAnchor === 'sink' ? 1 : 0.5) : 0)}px`, top: `${props.y}px`,
      ...(props.title === undefined ? {} : {
        width: `${width()}px`,
        '--title-height': `${props.title.height}px`,
        '--dinkster-canvas-title-size': `${props.title.fontSize}px`,
        transform: `scale(${scale()})`,
      }),
    }}>
      <ProductTextInput
        data-testid={`${props.testid}-input`}
        spellcheck={false}
        placeholder={props.placeholder}
        readOnly={pending()}
        aria-invalid={refusal() !== undefined}
        aria-describedby={refusal() === undefined ? undefined : `${props.testid}-refusal`}
        onInput={(event) => measureName(event.currentTarget)}
        ref={(el) =>
          queueMicrotask(() => {
            if (!live) return
            el.value = props.initial
            el.focus()
            el.select()
          })
        }
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void commit(e.currentTarget.value)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            props.onCancel()
          }
        }}
        onBlur={() => props.onCancel()}
      />
      <Show when={refusal()}>{(text) => <div id={`${props.testid}-refusal`}><ProductNotice tone="error">{text()}</ProductNotice></div>}</Show>
    </div>
  )
}
