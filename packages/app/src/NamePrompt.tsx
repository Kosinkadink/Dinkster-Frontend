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
import { ProductNotice } from './ProductForm.js'

export function NamePrompt(props: {
  x: number
  y: number
  /** Title geometry at normal zoom; pointer-anchored prompts omit it. */
  title?: { readonly width: number; readonly height: number; readonly fontSize: number; readonly scale: number }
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
    <div class="net-prompt" classList={{ 'canvas-title-prompt': props.title !== undefined }} data-testid={props.testid} aria-busy={pending()} style={{
      left: `${props.x}px`, top: `${props.y}px`,
      ...(props.title === undefined ? {} : {
        width: `${props.title.width}px`,
        '--title-height': `${props.title.height}px`,
        '--dinkster-canvas-title-size': `${props.title.fontSize}px`,
        '--dinkster-canvas-title-weight': canvasPaintTokens.type.semiboldWeight,
        transform: `scale(${Math.max(1, props.title.scale)})`,
      }),
    }}>
      <input
        data-testid={`${props.testid}-input`}
        spellcheck={false}
        placeholder={props.placeholder}
        readOnly={pending()}
        aria-invalid={refusal() !== undefined}
        aria-describedby={refusal() === undefined ? undefined : `${props.testid}-refusal`}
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
