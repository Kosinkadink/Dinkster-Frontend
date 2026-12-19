import { jsonSameValue, type Json, type JsonObject } from '@dinkster/core'
import { CANVAS_EDITOR_INSET, CanvasEditorControls, CanvasEditorPicture, CanvasMediaPicture, CanvasMediaSummary, CanvasRegionControls,
  CanvasRegions, CanvasShapeFrame, type CanvasRegionFields } from '@dinkster/ui'
import { Show, createMemo, createSignal } from 'solid-js'
import { changeRegion, editableRegions, regionsInput, writeRegions } from './edited-regions.js'
import type { MediaSpaceProps } from './InNodeMediaSpaces.js'
import { useAppMessage } from './locale.js'

export interface RegionsSpaceProps extends Omit<MediaSpaceProps, 'commit'> {
  readonly color: string
  readonly incoming: Json | undefined
  readonly wired: boolean
  readonly runKey?: string | undefined
  readonly openSections: readonly string[]
  readonly setSection: (section: string, open: boolean) => void
  readonly commit: (values: Readonly<Record<string, Json>>) => void
}

/** A regions field's frame-zero picture and selected-box rows. */
export function RegionsSpace(props: RegionsSpaceProps) {
  const message = useAppMessage()
  const [picked, setPicked] = createSignal<number>()
  const [focusLabel, setFocusLabel] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const frame = createMemo(() => {
    const image = props.choice('size') === 'image'
    const width = image ? props.source?.media.width : props.field('frame_width')
    const height = image ? props.source?.media.height : props.field('frame_height')
    return typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0 ? { width, height } : undefined
  }, undefined, { equals: (a, b) => a?.width === b?.width && a?.height === b?.height })
  const same = jsonSameValue
  const incoming = createMemo(() => props.incoming === undefined || frame() === undefined ? undefined : regionsInput(props.incoming, frame()!))
  const stored = createMemo(() => frame() === undefined ? undefined : regionsInput(props.field('regions'), frame()!))
  const deferred = () => props.field('last_incoming') === null && props.field('follow_run') === (props.runKey ?? '')
  const replaced = () => props.wired && props.field('keep') !== true
    && !deferred() && incoming() !== undefined && !same(incoming(), props.field('last_incoming'))
  const changed = () => props.wired && !replaced() && props.field('last_incoming') != null
    && !same(props.field('regions'), props.field('last_incoming'))
  const value = createMemo(() => replaced()
    ? incoming() : stored() ?? incoming(), undefined, { equals: same })
  const boxes = createMemo(() => editableRegions(value()) ?? [])
  const fixed = () => props.fixed('regions') || frame() === undefined
  const store = (records: readonly JsonObject[]) => {
    const size = frame()
    if (!size || fixed()) return
    const regions = writeRegions(records, size)
    if (same(regions, value())) return
    props.commit({ regions, ...(props.wired && incoming() !== undefined ? { last_incoming: incoming()!, follow_run: '' } : {}) })
  }
  const select = (index: number | undefined) => { setFocusLabel(false); setPicked(index) }
  const change = (index: number, fields: Partial<CanvasRegionFields>) => {
    const box = boxes()[index]
    if (!box) return
    const updated = changeRegion(box, fields)
    if (!same(updated, box.record)) store(boxes().map((item, at) => at === index ? updated : item.record))
  }
  const picture = () => <CanvasRegions frame={frame()!} boxes={boxes().map((box) => box.fields)} color={props.color}
    selected={picked()} disabled={fixed()} label={message('regionsWidget.open')}
    empty={message(props.wired && props.incoming === undefined && !boxes().length ? 'inNodeRegions.beforeRun' : 'inNodeRegions.empty')}
    bringToFront={message('inNodeRegions.bringToFront')} sendToBack={message('inNodeRegions.sendToBack')}
    removeLabel={message('inNodeRegions.remove')} resetLabel={message('inNodeRegions.reset')}
    wired={props.wired} changed={changed()} onSelect={select}
    onAdd={(box) => {
      const index = boxes().length
      store([...boxes().map((item) => item.record), { box: { ...box }, label: '', score: null, id: null, mask: null, properties: {} }])
      setFocusLabel(true); setPicked(index)
    }}
    onChange={change}
    onRemove={(index) => { select(undefined); store(boxes().filter((_, at) => at !== index).map((item) => item.record)) }}
    onOrder={(index, front) => {
      const box = boxes()[index]
      if (!box) return
      const others = boxes().filter((_, at) => at !== index).map((item) => item.record)
      store(front ? [...others, box.record] : [box.record, ...others])
      select(front ? others.length : 0)
    }}
    onReset={() => {
      if (fixed() || incoming() === undefined) return
      props.commit({ regions: incoming()!, last_incoming: incoming()!, follow_run: '' }); select(undefined)
    }} />
  return <>
    <CanvasEditorPicture resizeLabel={message('inNodeEditor.pictureHeight')}
      {...(!frame() ? { message: message('inNodeMedia.notKnown') } : {})}>
      <Show when={frame()}>
        <Show when={props.choice('size') === 'image' && props.source && !failed()}
          fallback={<CanvasShapeFrame size={frame()!} inset={CANVAS_EDITOR_INSET}>{picture()}</CanvasShapeFrame>}>
          <CanvasMediaPicture src={props.source!.src} video={false} sourceBox={props.source!.media.box} inset={CANVAS_EDITOR_INSET} onError={() => setFailed(true)}>
            {picture()}
          </CanvasMediaPicture>
        </Show>
      </Show>
    </CanvasEditorPicture>
    <CanvasEditorControls measured={props.measured}>
      <Show when={changed()}><CanvasMediaSummary stacked incoming={message('inNodeRegions.changed')}
        kept={props.field('keep') === true ? '' : message('inNodeRegions.replace')} /></Show>
      <Show when={picked() === undefined || !boxes()[picked()!] ? undefined : picked()! + 1} keyed>{(key) =>
        <CanvasRegionControls box={boxes()[key - 1]!.fields} frame={frame()!} defaultColor={props.color} focusLabel={focusLabel()}
          readOnly={fixed()}
          textOpen={props.openSections.includes('text')} positionOpen={props.openSections.includes('position')}
          onFold={props.setSection} onChange={(fields) => { const index = picked(); if (index !== undefined && !fixed()) change(index, fields) }}
          labels={{ label: message('inNodeRegions.label'), textAndColors: message('inNodeRegions.textAndColors'), text: message('inNodeRegions.text'),
            colors: message('inNodeRegions.colors'), addColor: message('inNodeRegions.addColor'),
            colorAt: (index) => message('inNodeRegions.colorAt', { index }), removeColorAt: (index) => message('inNodeRegions.removeColorAt', { index }),
            position: message('inNodeRegions.position'), x: message('inNodeShape.x'), y: message('inNodeShape.y'),
            width: message('inNodeRegions.width'), height: message('inNodeRegions.height') }} />
      }</Show>
    </CanvasEditorControls>
  </>
}
