import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js'
import { ProductButton, productGeometry } from '@dinkster/ui'
import {
  asNodeId,
  occurrencesForView,
  parseTypedLiteralWire,
} from '@dinkster/core'
import type { AppState, Tab } from './app-state.js'
import {
  editorInputSource,
  readEditorRegions,
  type EditorInputAddress,
} from './in-node-editor-source.js'
import {
  readImageCompareInput,
  type CompareFrame,
} from './image-compare-frames.js'
import { ImageCompareSpace } from './InNodeImageCompareSpace.js'
import { useAppMessage } from './locale.js'
import { useSignal } from './solid-adapter.js'

export interface TemporaryWireTarget {
  readonly tab: Tab
  readonly at: EditorInputAddress
  readonly label: string
  readonly point: () => { x: number; y: number; right: number; bottom: number }
  readonly valid: () => boolean
}

export function TemporaryWireViewer(props: {
  app: AppState
  a: TemporaryWireTarget
  b?: TemporaryWireTarget
  close: () => void
  compare: () => void
}) {
  const message = useAppMessage()
  const principal = useSignal(
    props.app.backendForTab(props.a.tab).connection.principalGeneration,
  )
  createEffect(() => {
    principal()
    if (!props.a.valid() || (props.b && !props.b.valid())) props.close()
  })
  const [frames, setFrames] = createSignal<{
    image_a: readonly CompareFrame[]
    image_b: readonly CompareFrame[]
  }>({ image_a: [], image_b: [] })
  const [text, setText] = createSignal<string>()
  const [pending, setPending] = createSignal(true)
  const [height, setHeight] = createSignal(0)
  let surface!: HTMLElement
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  onMount(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setHeight(entry.borderBoxSize[0]!.blockSize)
    })
    observer.observe(surface)
    onCleanup(() => observer.disconnect())
    void Promise.all(
      ([props.a, props.b] as const).map(async (target, index) => {
        if (!target?.valid()) return
        const { signal } = controller
        const source = editorInputSource(
          props.app,
          target.tab,
          target.at,
          signal,
        )
        if (source?.kind === 'literal' && index === 0) {
          const execution = props.app.executionForTab(target.tab)
          const compiled = props.app.compilePreviews.compileTabCached(
            target.tab,
          )
          const artifact = execution?.artifact
          // Primitives lower to literals. Only call them last-run values when this
          // unchanged recipe actually executed the receiving occurrence.
          if (
            !artifact ||
            execution.status !== 'completed' ||
            !compiled?.ok ||
            compiled.artifact.schemaHash !== artifact.schemaHash ||
            compiled.artifact.semanticHash !== artifact.semanticHash
          )
            return
          const ids = occurrencesForView({
            instancePath: target.at.instancePath,
            runtimeIds: new Set(Object.keys(execution.nodes)),
            toSource: artifact.provenance.toSource,
          }).own.get(asNodeId(target.at.nodeId))
          if (!ids?.length) return
          const value =
            parseTypedLiteralWire(source.value)?.value ?? source.value
          if (typeof value === 'string' || typeof value === 'number')
            setText(String(value))
          return
        }
        // This surface promises a retained run value, never a selected-file fallback.
        if (source?.kind !== 'producer') return
        const peek = await source.values.peek(source.query, { signal })
        if (!source.current() || !target.valid() || !peek.available) return
        if (index === 0 && peek.descriptor.value !== undefined)
          setText(String(peek.descriptor.value))
        if (
          index === 0 &&
          peek.descriptor.typeId === 'STRING' &&
          peek.descriptor.value === undefined
        ) {
          const value = await readEditorRegions(
            props.app,
            target.tab,
            target.at,
            signal,
          )
          if (source.current() && target.valid() && typeof value === 'string')
            setText(value)
        }
        const value = await readImageCompareInput(
          props.app,
          target.tab,
          target.at,
          signal,
        )
        if (!source.current() || !target.valid()) return
        setFrames((old) => ({
          ...old,
          [index === 0 ? 'image_a' : 'image_b']: value,
        }))
      }),
    )
      .catch(() => undefined)
      .finally(() => {
        if (!controller.signal.aborted) setPending(false)
      })
  })
  return (
    <section
      class="temporary-wire-viewer"
      role="region"
      aria-label={message(
        props.b ? 'wireViewer.compareTitle' : 'wireViewer.title',
      )}
      data-testid="temporary-wire-viewer"
      ref={surface}
      use:productGeometry={{
        left: `clamp(var(--dinkster-space-8), ${(props.b ?? props.a).point().x}px, calc(${(props.b ?? props.a).point().right}px - var(--temporary-wire-width) - var(--dinkster-space-16)))`,
        top: `clamp(var(--dinkster-space-8), ${(props.b ?? props.a).point().y}px, calc(${(props.b ?? props.a).point().bottom}px - ${height()}px - var(--dinkster-space-8)))`,
      }}
    >
      <header class="temporary-wire-heading">
        <strong>
          {message(props.b ? 'wireViewer.compareTitle' : 'wireViewer.title')}
        </strong>
        <ProductButton fill="quiet" onClick={props.close}>
          {message('common.close')}
        </ProductButton>
      </header>
      <p class="temporary-wire-notice">{message('wireViewer.notice')}</p>
      <div class="temporary-wire-label">
        {message('wireViewer.sideA', { wire: props.a.label })}
      </div>
      <Show when={props.b}>
        {(b) => (
          <div class="temporary-wire-label">
            {message('wireViewer.sideB', { wire: b().label })}
          </div>
        )}
      </Show>
      <Show when={!pending()} fallback={<p>{message('wireViewer.loading')}</p>}>
        <Show
          when={
            frames().image_a.length && (!props.b || frames().image_b.length)
          }
          fallback={
            <pre class="temporary-wire-value">
              {!props.b && text() !== undefined
                ? text()
                : message('wireViewer.unavailable')}
            </pre>
          }
        >
          <div class="temporary-wire-picture">
            <ImageCompareSpace frames={frames()} />
          </div>
        </Show>
      </Show>
      <Show when={!props.b && !pending() && frames().image_a.length}>
        <ProductButton onClick={props.compare}>
          {message('wireViewer.chooseSecond')}
        </ProductButton>
      </Show>
    </section>
  )
}
