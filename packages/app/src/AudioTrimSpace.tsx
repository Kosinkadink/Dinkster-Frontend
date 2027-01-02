import { asNodeId, asPortId, isAssetRefValue, occurrenceWalker } from '@dinkster/core'
import type { NodePreview, WheelNavigationMode } from '@dinkster/canvas'
import { CanvasEditorControls, CanvasEditorPicture, CanvasMediaSummary, CanvasTrimStrip, formatTrimTime } from '@dinkster/ui'
import { Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js'
import { Portal } from 'solid-js/web'
import type { AppState, Tab } from './app-state.js'
import { useAsset } from './asset-view.js'
import { audioPreview } from './audio-preview.js'
import { AudioTransport } from './AudioTransport.js'
import { editorInputSource, type EditorInputAddress } from './in-node-editor-source.js'
import type { MediaSpaceProps } from './InNodeMediaSpaces.js'
import { useAppMessage } from './locale.js'
import { representedFileOf } from './media-before-run.js'

export function createTrimAudioSource(app: AppState, target: () => { tab: Tab; at: EditorInputAddress } | undefined) {
  const [media, setMedia] = createSignal<NodePreview>()
  const selected = createMemo(() => {
    const input = target()
    const resolve = input && app.registryForTab(input.tab)?.resolve
    if (!input || !resolve) return undefined
    const { tab, at } = input
    const backend = app.backendForTab(tab)
    if (backend.protocol !== 'dinkster') return undefined
    const walker = occurrenceWalker(tab.store.doc, resolve)
    const source = walker.sourceOf({ ...at, endpoint: { node: asNodeId(at.nodeId), tap: asPortId(at.inputId) } })
    const file = source?.kind === 'producer' && representedFileOf(walker, source, at)
    if (file && file.represents.rendition === 'audio' && isAssetRefValue(file.value)) {
      return useAsset(backend.connection, file.value.digest)
    }
    return input
  })
  createEffect(() => {
    const input = selected()
    if (!input) return setMedia(undefined)
    const request = new AbortController()
    onCleanup(() => request.abort())
    if ('blob' in input) {
      setMedia(undefined)
      let src: string | undefined
      onCleanup(() => { if (src) URL.revokeObjectURL(src) })
      void input.blob(request.signal).then(blob => {
        if (!blob || request.signal.aborted || !input.current()) return
        src = URL.createObjectURL(blob)
        setMedia({ kind: 'audio', src })
      }).catch(() => { /* Revoked or unavailable assets have no waveform. */ })
      return
    }
    // A partial load or generated sound must use the exact producer's samples.
    const { tab, at } = input
    const live = editorInputSource(app, tab, at, request.signal, () => app.compilePreviews.previewComparisonCompile(tab))
    if (live?.kind !== 'producer') return setMedia(undefined)
    const { values, query, current } = live
    setMedia(previous => previous?.audio?.identity === JSON.stringify(query) ? previous : undefined)
    void values.peek(query, { signal: request.signal }).then(peek => {
      if (!current()) return
      setMedia(peek.available && peek.descriptor.typeId === 'AUDIO'
        ? { kind: 'audio', audio: audioPreview(values, query, peek.descriptor, peek.renditions) } : undefined)
    }).catch(() => { if (current()) setMedia(undefined) })
  })
  return media
}

export function AudioTrimSpace(props: Omit<MediaSpaceProps, 'source'> & {
  media: NodePreview | undefined
  navigation: WheelNavigationMode | false
}) {
  const message = useAppMessage()
  let picture!: HTMLDivElement
  const [duration, setDuration] = createSignal(0)
  const [draft, setDraft] = createSignal<Record<string, number>>()
  const [scrub, setScrub] = createSignal<number>()
  const frames = () => props.choice('unit') === 'frames'
  const startKey = () => frames() ? 'start_frame' : 'start'
  const lengthKey = () => frames() ? 'frame_count' : 'length'
  const field = (key: string) => {
    const value = props.field(key)
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined
  }
  const scale = createMemo(() => frames() ? field('fps') ?? 0 : 1)
  const total = () => duration() * scale()
  const identity = createMemo(() => props.media?.audio?.identity ?? props.media?.src)
  const range = (values?: Record<string, number>) => {
    const value = values?.[startKey()] ?? field(startKey())
    const length = values?.[lengthKey()] ?? field(lengthKey())
    if (value === undefined || length === undefined || !(total() > 0)) return undefined
    const start = Math.max(0, Math.min(total(), value < 0 ? total() + value : value))
    return { start, end: Math.min(total(), start + length) }
  }
  const committed = createMemo(() => {
    const cut = range()
    return cut && { start: cut.start / scale(), end: cut.end / scale() }
  }, undefined, { equals: (a, b) => a?.start === b?.start && a?.end === b?.end })
  const shown = createMemo(() => range(draft()))
  const format = (value: number) => frames() ? message('inNodeTrim.frames', { value: Math.round(value) }) : formatTrimTime(value)
  const playable = () => (shown()?.end ?? 0) > (shown()?.start ?? 0)
  const preview = props.preview
  createEffect(() => preview?.(draft()))
  onCleanup(() => preview?.(undefined))
  createEffect(() => { identity(); scale(); setDraft(undefined); setScrub(undefined) })
  return <>
    <CanvasEditorPicture ref={element => { picture = element }} resizeLabel={message('inNodeEditor.pictureHeight')}
      message={identity() ? undefined : message('audioPreview.noInput')} />
    <CanvasEditorControls measured={props.measured}>
      <Show when={identity()} keyed>{source =>
        <AudioTransport media={props.media!} decodeWaveform={!props.media?.audio} onDuration={setDuration} range={committed()}
          timeline={(waveform, time, seek) => <Portal mount={picture}>
            <CanvasTrimStrip source={source} waveform={{ content: waveform, fullLabel: message('audioPreview.full') }} navigation={props.navigation}
              label={message('audioPreview.position')} total={total()} start={shown()?.start ?? 0} end={shown()?.end ?? 0}
              disabled={!shown()} startKnown={!!shown()} endKnown={!!shown()}
              startFixed={props.fixed(startKey())} endFixed={props.fixed(lengthKey())}
              startHint={props.wireHint?.(startKey())} endHint={props.wireHint?.(lengthKey())} refuse={props.refuse}
              startColor={props.wireColor?.(startKey())} endColor={props.wireColor?.(lengthKey())}
              minimumSpan={frames() ? 1 : 0.01} secondSpan={scale() || 1}
              format={format} playhead={playable() ? scrub() ?? time() * scale() : undefined} onSeek={playable() ? setScrub : undefined}
              onSeekEnd={() => { if (scrub() !== undefined) seek(scrub()! / scale()); setScrub(undefined) }}
              onMove={(from, to, _preview, handle) => {
                const round = (value: number) => frames() ? Math.round(value) : Number(value.toFixed(9))
                const relative = (field(startKey()) ?? 0) < 0 && round(from - total()) < 0
                const start = relative ? round(from - total()) : round(from)
                setDraft({
                  ...(handle !== 'end' && !props.fixed(startKey()) ? { [startKey()]: start } : {}),
                  ...(handle !== 'move' && !props.fixed(lengthKey()) ? { [lengthKey()]: round(to - from) } : {}),
                })
              }} onEnd={cancelled => {
                const values = draft()
                if (!values || cancelled) { setDraft(undefined); return }
                const settle = () => { if (draft() === values) setDraft(undefined) }
                void Promise.resolve(props.commit(values)).then(settle, settle)
              }} />
          </Portal>} />}
      </Show>
      <Show when={identity() ? shown() : undefined}>{cut =>
        <CanvasMediaSummary incoming={message('inNodeTrim.incoming', { value: format(total()) })}
          kept={playable() ? message('inNodeTrim.keptRange', {
            start: frames() ? Math.round(cut().start) : format(cut().start), end: format(cut().end),
          })
            : message('audioPreview.emptyRange')} />}
      </Show>
    </CanvasEditorControls>
  </>
}
