import { For, Index, Show, createEffect, createSignal, onCleanup, untrack, type JSX } from 'solid-js'
import { formatByteSize, type WidgetRegistry } from '@dinkster/core'
import {
  boundaryFieldNode,
  CanvasRenderer,
  canvasColorsForTheme,
  canvasPaintTokens,
  canvasTypePaintForTheme,
  createRegistryPainter,
  defaultTokens,
  type DesignTokens,
  type LayoutRow,
  type Scene,
  type SceneNode,
  type TextMeasurer,
  registryWidgetMeasure,
} from '@dinkster/canvas'
import { createWidgetRegistry, curveEditorInterpolations, curveInterpolator, registerCoreWidgets, widgetRegistrationDoors } from '@dinkster/widgets'
import {
  GALLERY_NODE_WIDTH,
  createInNodeEditorScene,
  inNodeEditorExamples,
  type EditorExampleState,
  type InNodeEditorExample,
} from '../../canvas/gallery/in-node-editors.js'
import {
  CanvasAnglePicture,
  CanvasCropOverlay,
  CanvasRegions,
  CanvasRegionControls,
  CanvasEditorControls,
  type CanvasRegionFields,
  CanvasFrameRuler,
  CanvasShapeFrame,
  CanvasShapePath,
  CanvasShapePoints,
  CanvasShapeTint,
  CanvasTrimStrip,
  formatTrimTime,
  CanvasMediaPlayback,
  CanvasMediaSummary,
  CanvasCurvePlot,
  CanvasEditorButtons,
  CanvasEditorChoice,
  CanvasEditorFact,
  CanvasEditorLine,
  CanvasEditorNote,
  CanvasEditorNumber,
  CanvasEditorNumbers,
  CanvasEditorPicture,
  CanvasEditorSection,
  CanvasEditorSpace,
  CanvasRecorderStrip,
  ProductButton,
  ProductSection,
  canvasEditorIcons,
  type CanvasCurveStrip,
  ProductScrollbar,
} from '../src/index.js'
import { MARGIN } from './row-editing.js'

type SpaceRow = Extract<LayoutRow, { kind: 'editorSpace' }>

const str = (state: EditorExampleState, key: string): string | undefined =>
  typeof state[key] === 'string' ? (state[key] as string) : undefined
const num = (state: EditorExampleState, key: string): number | undefined =>
  typeof state[key] === 'number' ? (state[key] as number) : undefined

const NO_BACKEND = 'Recording uploads require a native Dinkster backend.'

/** The height the no-backend sentence takes at an editor's inner width, as the page draws it. */
function noBackendHeight(width: number): number {
  const probe = document.createElement('div')
  probe.className = 'dinkster-canvas-editor'
  // Off the page; the editor's own padding is added to the inner width.
  probe.style.left = '-10000px'
  probe.style.width = `${width + canvasPaintTokens.node.editorSpace.pad * 2}px`
  const note = document.createElement('div')
  note.className = 'dinkster-canvas-editor-note'
  note.dataset['wrap'] = 'true'
  note.textContent = NO_BACKEND
  probe.append(note)
  document.body.append(probe)
  const height = note.offsetHeight
  probe.remove()
  return height
}

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

/** A fixed still standing for a picture: a captured frame, a turned model, or the run's images. */
function Still(props: { kind: 'frame' | 'model' | 'live' | 'image-a' | 'compare' }) {
  return (
    <svg viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect class="dinkster-gallery-still-back" data-kind={props.kind} x="0" y="0" width="320" height="180" />
      <Show when={props.kind === 'compare'}>
        <rect class="dinkster-gallery-still-back" data-kind="image-b" x="160" y="0" width="160" height="180" />
        <line class="dinkster-gallery-still-divider" x1="160" y1="0" x2="160" y2="180" />
        <circle class="dinkster-gallery-still-handle" cx="160" cy="90" r="9" />
      </Show>
      <Show when={props.kind === 'model'}>
        <path class="dinkster-gallery-still-shape" d="M 130 60 L 200 45 L 205 125 L 135 140 Z" />
        <path class="dinkster-gallery-still-light" d="M 130 60 L 200 45 L 180 30 L 112 44 Z" />
      </Show>
      <Show when={props.kind === 'frame' || props.kind === 'live' || props.kind === 'image-a'}>
        <circle class="dinkster-gallery-still-shape" cx="160" cy="82" r="34" />
        <rect class="dinkster-gallery-still-shape" x="112" y="120" width="96" height="60" rx="20" />
      </Show>
    </svg>
  )
}

/** A small stand-in for a stored frame or a last 3D view, drawn in the canvas's own colors. */
function thumbnailOf(kind: 'frame' | 'view', tokens: DesignTokens): HTMLCanvasElement {
  const image = document.createElement('canvas')
  image.width = 32
  image.height = 32
  const context = image.getContext('2d')!
  context.fillStyle = tokens.colors.nodeHeader
  context.fillRect(0, 0, 32, 32)
  context.fillStyle = tokens.colors.selection
  context.beginPath()
  if (kind === 'frame') {
    context.arc(16, 13, 7, 0, Math.PI * 2)
    context.fill()
    context.fillRect(7, 22, 18, 10)
  } else {
    context.moveTo(9, 11); context.lineTo(21, 8); context.lineTo(23, 22); context.lineTo(11, 25)
    context.closePath()
    context.fill()
  }
  return image
}

/** The wired histograms of the curve's examples, as bar heights, by the name an example's state gives. */
const GALLERY_HISTOGRAMS: Readonly<Record<string, readonly number[]>> = {
  rising: Array.from({ length: 30 }, (_, index) => 0.12 + Math.abs(Math.sin(index / 4)) * 0.55),
  falling: Array.from({ length: 30 }, (_, index) => 0.08 + Math.max(0, 1 - index / 22) * 0.8),
}

/** An editor's own number in an example: it steps and is typed in, and keeps what it was given. */
function GalleryNumber(props: { label: string; value: number | undefined; min?: number; max?: number; step?: number; precision?: number }) {
  const [value, setValue] = createSignal(untrack(() => props.value))
  return <CanvasEditorNumber {...props} value={value()} onChange={setValue} />
}

/** An editor's own choice in an example: it opens in place and keeps what is picked. */
function GalleryChoice(props: { label: string; value: string; options: readonly string[] }) {
  const [value, setValue] = createSignal(untrack(() => props.value))
  return <CanvasEditorChoice {...props} value={value()} onChange={setValue} />
}

/** A few numbers of an editor's own in an example, kept as one value. */
function GalleryNumbers(props: { label: string; value: readonly number[] }) {
  const [value, setValue] = createSignal(untrack(() => props.value))
  return <CanvasEditorNumbers label={props.label} count={props.value.length} value={value()} onChange={setValue} />
}

/** What one unfolded editor's controls show in an example, by its view. */
function EditorBody(props: { row: SpaceRow; example: InNodeEditorExample; declared: Readonly<Record<string, unknown>>; measured: (height: number) => void }): JSX.Element {
  const state = (): EditorExampleState => props.example.states?.[props.row.valueKey] ?? {}
  const stored = () => props.example.values?.[props.row.valueKey] as { name?: string } | undefined
  const picture = (content: JSX.Element, extra: { message?: JSX.Element; loading?: boolean; actions?: JSX.Element } = {}) => (
    <CanvasEditorPicture
      ref={(element) => { element.style.height = `${props.row.picture?.height ?? 0}px` }}
      resizeLabel="Picture height"
      {...extra}
    >
      {content}
    </CanvasEditorPicture>
  )
  switch (props.row.viewId) {
    case 'core.audioRecord': {
      const status = () => str(state(), 'status') ?? (stored() ? 'ready' : 'idle')
      const recording = () => status() === 'recording'
      const seconds = () => num(state(), 'seconds') ?? 7
      const words: Record<string, string> = {
        idle: 'Microphone off', waiting: 'Waiting for permission', recording: 'Listening...', saving: 'Saving',
        ready: 'Ready', denied: 'Permission denied', uploadFailed: 'Upload failed', noMicrophone: 'No microphone found',
      }
      if (status() === 'noBackend') return <CanvasEditorNote tone="muted" wrap>{NO_BACKEND}</CanvasEditorNote>
      const actions = () => status() === 'ready'
        ? [{ label: 'Play', icon: canvasEditorIcons.play }, { label: 'Remove clip', icon: canvasEditorIcons.remove, intent: 'remove' as const }]
        : status() === 'uploadFailed'
          ? [{ label: 'Upload again', icon: canvasEditorIcons.retry }, { label: 'Discard clip', icon: canvasEditorIcons.remove, intent: 'remove' as const }]
          : recording()
            ? [{ label: 'Discard take', icon: canvasEditorIcons.remove, intent: 'remove' as const }]
            : []
      const wave = () => recording() || status() === 'ready' || status() === 'uploadFailed'
        ? Array.from({ length: 48 }, (_, index) => Math.sin(index * 0.9) * (0.3 + 0.5 * Math.abs(Math.sin(index / 7))))
        : []
      return (
        <>
          <CanvasRecorderStrip
            recording={recording()}
            roundLabel={recording() ? 'Stop' : 'Record'}
            roundDisabled={status() === 'waiting' || status() === 'saving'}
            status={words[status()] ?? status()}
            {...(recording() ? { detail: `${clock(seconds())}, ${formatByteSize(num(state(), 'bytes') ?? 0)}` }
              : status() === 'ready' || status() === 'uploadFailed' ? { detail: '0:07' } : {})}
            waveform={wave()}
            actions={actions()}
          />
          <CanvasEditorLine dimmed={recording()}>
            <GalleryChoice label="Microphone" value="Default microphone" options={['Default microphone', 'USB microphone']} />
          </CanvasEditorLine>
          <CanvasEditorLine dimmed={recording()}>
            <GalleryNumber label="Limit (s)" value={60} min={1} max={300} />
          </CanvasEditorLine>
          <Show when={status() === 'uploadFailed'} fallback={
            <CanvasEditorNote tone={stored() ? undefined : 'muted'}>{stored() ? `Stored: ${stored()!.name}` : 'Nothing stored'}</CanvasEditorNote>
          }>
            <CanvasEditorNote tone="problem">{str(state(), 'error')}</CanvasEditorNote>
          </Show>
        </>
      )
    }
    case 'core.webcam': {
      const camera = () => str(state(), 'camera') ?? 'off'
      const message = () => camera() === 'error' ? <CanvasEditorNote tone="problem" details={{ label: 'Details', title: 'The camera could not be started.', ...(str(state(), 'error') === undefined ? {} : { body: str(state(), 'error')! }) }}>
        Camera unavailable.
      </CanvasEditorNote>
        : camera() === 'wired' ? state()['known'] === false ? 'Not known yet' : undefined
          : camera() === 'off' && !stored() ? 'No frame stored yet' : undefined
      return (
        <>
          {picture(
            <Show when={message() === undefined}>
              <Still kind={camera() === 'live' || camera() === 'capturing' ? 'live' : 'frame'} />
            </Show>,
            message() === undefined ? {} : { message: message()! },
          )}
          <CanvasEditorButtons buttons={camera() === 'live' || camera() === 'capturing'
            ? [
                { label: camera() === 'capturing' ? 'Capturing...' : 'Capture frame', icon: canvasEditorIcons.capture, pending: camera() === 'capturing' },
                { label: 'Stop', icon: canvasEditorIcons.stop, intent: 'remove' },
              ]
            : [{ label: 'Start camera', icon: canvasEditorIcons.capture, disabled: camera() === 'wired' }]} />
          <Show when={camera() !== 'wired' || state()['known'] !== false}>
            <CanvasEditorNote tone={stored() || camera() === 'wired' ? undefined : 'muted'}>
              {camera() === 'wired' ? 'The image from the last run' : stored() ? `Stored: ${stored()!.name}` : 'Nothing stored'}
            </CanvasEditorNote>
          </Show>
        </>
      )
    }
    case 'core.load3d': {
      const view = () => str(state(), 'view') ?? 'none'
      const wired = () => state()['wired'] === true
      const messages: Record<string, string> = {
        none: 'No model chosen', loading: 'Loading model', unavailable: 'Model unavailable', unknown: 'Not known yet',
      }
      const open = (id: string) => props.row.openSections?.includes(id) === true
      return (
        <>
          {picture(
            <Show when={view() === 'model'}><Still kind="model" /></Show>,
            {
              ...(view() === 'unavailable' ? { message: <CanvasEditorNote tone="problem" details={{ label: 'Details', title: 'The model could not be shown.' }}>Model unavailable.</CanvasEditorNote> }
                : messages[view()] !== undefined ? { message: messages[view()]! } : {}),
              ...(view() === 'loading' ? { loading: true } : {}),
              ...(!wired() && view() === 'model'
                ? { actions: (
                    <>
                      <Show when={str(state(), 'notice')}>{(notice) => <CanvasEditorNote>{notice()}</CanvasEditorNote>}</Show>
                      <CanvasEditorButtons buttons={[state()['recording'] === true
                        ? { label: 'Stop recording', icon: canvasEditorIcons.stop, intent: 'remove' }
                        : { label: 'Record viewport', icon: canvasEditorIcons.record }]} />
                    </>
                  ) }
                : {}),
            },
          )}
          <CanvasEditorLine dimmed={wired() || view() !== 'model'}>
            <GalleryChoice label="Camera projection" value="Perspective" options={['Perspective', 'Orthographic']} />
          </CanvasEditorLine>
          <CanvasEditorLine dimmed={wired() || view() !== 'model'}>
            <GalleryNumber label="Field of view" value={35} min={10} max={150} />
          </CanvasEditorLine>
          <CanvasEditorSection label="Model placement" open={open('placement')}>
            <CanvasEditorLine><GalleryNumbers label="Position X Y Z" value={[0, 0, 0]} /></CanvasEditorLine>
            <CanvasEditorLine><GalleryNumbers label="Rotation X Y Z W" value={[0, 0, 0, 1]} /></CanvasEditorLine>
            <CanvasEditorLine><GalleryNumbers label="Scale X Y Z" value={[1, 1, 1]} /></CanvasEditorLine>
          </CanvasEditorSection>
          <CanvasEditorSection label="Animation" open={open('animation')}>
            <CanvasEditorLine><GalleryChoice label="Clip" value="Walk" options={['Walk', 'Run', 'Idle']} /></CanvasEditorLine>
            <CanvasEditorLine><GalleryNumber label="Time (s)" value={0.4} min={0} step={0.1} precision={2} /></CanvasEditorLine>
            <CanvasEditorLine><GalleryNumber label="Speed" value={1} min={0} step={0.1} precision={1} /></CanvasEditorLine>
            <CanvasEditorButtons buttons={[{ label: 'Play animation', icon: canvasEditorIcons.play }]} />
          </CanvasEditorSection>
        </>
      )
    }
    case 'core.imageCompare': {
      const images = () => num(state(), 'images') ?? 0
      return (
        <>
          {picture(
            <Show when={images() > 0}><Still kind={images() === 2 ? 'compare' : 'image-a'} /></Show>,
            images() === 0 ? { message: 'Run to compare' } : {},
          )}
          <CanvasEditorLine dimmed={images() < 2}><GalleryNumber label="Wipe divider (%)" value={50} min={0} max={100} /></CanvasEditorLine>
          <CanvasEditorLine dimmed={images() < 1}>
            <GalleryChoice label="Image A frame" value={images() > 0 ? '1 of 1' : 'No images'} options={images() > 0 ? ['1 of 1'] : []} />
          </CanvasEditorLine>
          <CanvasEditorLine dimmed={images() < 2}>
            <GalleryChoice label="Image B frame" value={images() > 1 ? '1 of 1' : 'No images'} options={images() > 1 ? ['1 of 1'] : []} />
          </CanvasEditorLine>
        </>
      )
    }
    case 'core.crop': {
      const [box, setBox] = createSignal({ x: 0.12, y: 0.08, width: 0.64, height: 0.76 })
      return <>
        {picture(<><Still kind="image-a" /><Show when={state()['known'] !== false}>
          <CanvasCropOverlay box={box()} label="Crop picture" onMove={setBox} onEnd={() => {}} />
        </Show></>)}
        <CanvasMediaSummary incoming="512 x 384 in" kept={state()['known'] === false ? 'Not known before a run' : 'keeps 328 x 292'} />
      </>
    }
    case 'core.regions': {
      const frame = { width: 640, height: 400 }
      const [boxes, setBoxes] = createSignal<readonly CanvasRegionFields[]>(state()['empty'] === true ? [] : [
        { x: 35, y: 28, width: 560, height: 330, label: 'background', text: '', colors: [] },
        { x: 230, y: 110, width: 210, height: 135, label: 'shop sign', text: 'OPEN', colors: [] },
      ])
      const [picked, setPicked] = createSignal<number | undefined>(state()['empty'] === true ? undefined : 1)
      const [added, setAdded] = createSignal(false)
      const [textOpen, setTextOpen] = createSignal(state()['open'] === true)
      const [positionOpen, setPositionOpen] = createSignal(state()['open'] === true)
      const select = (index: number | undefined) => { setAdded(false); setPicked(index) }
      return <>{picture(<CanvasShapeFrame size={frame}><CanvasRegions frame={frame} boxes={boxes()} color={defaultTokens.typeColors['REGION'] ?? ''}
        selected={picked()} label="Boxes picture" empty="Drag to draw a box." bringToFront="Bring to front" sendToBack="Send to back"
        removeLabel="Remove box" resetLabel="Reset to wired regions" onSelect={select}
        onAdd={(box) => { setPicked(undefined); setBoxes([...boxes(), { ...box, text: '', colors: [] }]); setAdded(true); setPicked(boxes().length - 1) }}
        onChange={(index, box) => setBoxes(boxes().map((item, at) => at === index ? { ...item, ...box } : item))}
        onRemove={(index) => { setPicked(undefined); setBoxes(boxes().filter((_, at) => at !== index)) }}
        onOrder={(index, front) => {
          const box = boxes()[index]!, rest = boxes().filter((_, at) => at !== index)
          setBoxes(front ? [...rest, box] : [box, ...rest]); setPicked(front ? rest.length : 0)
        }} /></CanvasShapeFrame>)}
        <CanvasEditorControls measured={props.measured}>
          <Show when={added()}><CanvasMediaSummary stacked incoming="Changed by hand." kept="New wired regions will replace these boxes." /></Show>
          <Show when={picked() === undefined ? undefined : picked()! + 1} keyed>{(ordinal) => <CanvasRegionControls box={boxes()[ordinal - 1]!} frame={frame}
          defaultColor={defaultTokens.typeColors['REGION'] ?? ''} focusLabel={added()}
          labels={{ label: 'label', textAndColors: 'Text and colors', text: 'text', colors: 'colors', addColor: 'Add color', colorAt: (index) => `colors ${index}`, removeColorAt: (index) => `Remove color ${index}`,
            position: 'Position', x: 'x', y: 'y', width: 'width', height: 'height' }}
          textOpen={textOpen()} positionOpen={positionOpen()} onFold={(section, open) => section === 'text' ? setTextOpen(open) : setPositionOpen(open)}
          onChange={(change) => setBoxes(boxes().map((item, at) => at === picked() ? { ...item, ...change } : item))} />}</Show></CanvasEditorControls>
      </>
    }
    case 'core.shape': {
      const look = str(state(), 'shape') ?? 'polygon'
      const frames = num(state(), 'frames') ?? 1
      const frame = { width: 1024, height: 1024 }
      const color = defaultTokens.typeColors['MASK'] ?? ''
      const [points, setPoints] = createSignal([{ x: 230, y: 170 }, { x: 760, y: 130 }, { x: 900, y: 590 }, { x: 560, y: 880 }, { x: 170, y: 660 }])
      const [picked, setPicked] = createSignal<number | undefined>(2)
      const [line, setLine] = createSignal([{ x: 200, y: 340 }, { x: 850, y: 720 }])
      const [box, setBox] = createSignal({ x: 0.2, y: 0.27, width: 0.6, height: 0.45 })
      const [at, setAt] = createSignal(Math.round(frames * 0.4))
      const wired = state()['wired'] === true
      // A wired position: a path of one point for each frame, the ellipse's centre on each in turn.
      const path = Array.from({ length: frames }, (_, index) => ({ x: 200 + index * 620 / Math.max(1, frames - 1), y: 700 - 420 * Math.sin(index / Math.max(1, frames - 1) * Math.PI) }))
      const shape = () => look === 'polygon' ? { kind: 'polygon' as const, points: points() }
        : look === 'gradient' ? { kind: 'gradient' as const, start: line()[0]!, end: line()[1]! }
        : look === 'path' ? { kind: 'ellipse' as const, x: path[at()]!.x - 120, y: path[at()]!.y - 90, width: 240, height: 180 }
        : { kind: 'ellipse' as const, x: box().x * 1024, y: box().y * 1024, width: box().width * 1024, height: box().height * 1024 }
      return <>
        {picture(<CanvasShapeFrame size={frame}>
          <Show when={look !== 'points'}>
            <CanvasShapeTint frame={frame} shape={shape()} color={color} grow={frames > 1 && look !== 'path' ? at() * 2 : 0} level={frames > 1 && look !== 'path' ? 1 - at() / frames : 1} />
          </Show>
          <Show when={look === 'path'}><CanvasShapePath frame={frame} points={path} current={at()} /></Show>
          <Show when={look === 'points'}><CanvasShapePoints frame={frame} points={points()} look="points" color={color} selected={picked()}
            label="Points picture" removeLabel="Remove point" onSelect={setPicked} onMove={setPoints} onEnd={() => {}}
            onAdd={(index, point) => { setPicked(index); setPoints([...points().slice(0, index), point, ...points().slice(index)]) }}
            onRemove={(index) => { setPicked(undefined); setPoints(points().filter((_, item) => item !== index)) }} /></Show>
          <Show when={look === 'polygon' && !wired}><CanvasShapePoints frame={frame} points={points()} look="polygon" color={color} selected={picked()}
            label="Shape picture" removeLabel="Remove point" onSelect={setPicked} onMove={setPoints} onEnd={() => {}}
            onAdd={(index, point) => { setPicked(index); setPoints([...points().slice(0, index), point, ...points().slice(index)]) }}
            onRemove={(index) => { setPicked(undefined); setPoints(points().filter((_, item) => item !== index)) }} /></Show>
          <Show when={look === 'gradient'}><CanvasShapePoints frame={frame} points={line()} look="line" color={color}
            label="Shape picture" removeLabel="Remove point" onMove={(moved) => setLine([...moved])} onEnd={() => {}} /></Show>
          <Show when={look === 'ellipse'}><CanvasCropOverlay box={box()} label="Shape picture" square={frame} shade={false} onMove={setBox} onEnd={() => {}} /></Show>
          <Show when={frames > 1}><CanvasMediaPlayback playing={false} label="Play" time={`${at() + 1} / ${frames}`} onClick={() => {}} /></Show>
        </CanvasShapeFrame>)}
        <Show when={(look === 'polygon' && !wired) || look === 'points'}>
          <CanvasEditorLine dimmed={picked() === undefined}><GalleryNumber label="x" value={points()[picked() ?? 0]?.x} /></CanvasEditorLine>
          <CanvasEditorLine dimmed={picked() === undefined}><GalleryNumber label="y" value={points()[picked() ?? 0]?.y} /></CanvasEditorLine>
        </Show>
        <Show when={frames > 1}><CanvasFrameRuler frame={at()} count={frames} label="Frame" onSeek={setAt} /></Show>
      </>
    }
    case 'core.trim': {
      const long = state()['long'] === true
      const fps = long ? 30 : 24
      const frames = state()['frames'] === true
      const second = frames ? fps : 1
      const total = (long ? 1500 : 6) * second
      const start = Number(props.example.values?.[frames ? 'unit.start_frame' : 'unit.start_time'] ?? 0.5 * second)
      const length = Number(props.example.values?.[frames ? 'unit.frame_count' : 'unit.duration'] ?? 2 * second)
      const [window, setWindow] = createSignal({ start, end: start + length })
      const [playing, setPlaying] = createSignal(false)
      const [playhead, setPlayhead] = createSignal(start)
      const format = (value: number) => frames ? `${Math.round(value)} frames` : formatTrimTime(value)
      const count = () => Math.round((window().end - window().start) * fps / second)
      const edge = (value: number) => frames ? value : formatTrimTime(value)
      return <>
        {picture(<><Still kind="image-a" /><CanvasMediaPlayback playing={playing()} label={playing() ? 'Pause' : 'Play'} time={format(playhead())}
          onClick={() => setPlaying(!playing())} /></>)}
        <CanvasEditorControls measured={props.measured}>
        <CanvasTrimStrip start={window().start} end={window().end} total={total} playhead={playhead()} label="Trim picture" format={format}
          thumbnails={Array.from({ length: long && !frames ? 10 : 5 }, () => '/templates/valley.jpg')}
          minimumSpan={second / fps} secondSpan={second} startFixed={state()['wired'] === 'start'} endFixed={state()['wired'] === 'duration'}
          startColor={state()['wired'] === 'start' ? defaultTokens.typeColors['FLOAT'] : undefined}
          endColor={state()['wired'] === 'duration' ? defaultTokens.typeColors['FLOAT'] : undefined}
          onSeek={setPlayhead} onMove={(start, end, preview) => { setWindow({ start, end }); setPlayhead(preview) }} onEnd={() => {}} />
        <CanvasMediaSummary incoming={`${format(total)} in`} compact={count() > 1 ? `Keeps ${count()} frames` : undefined}
          kept={count() === 1 ? 'Keeps 1 frame' : `Keeps ${edge(window().start)} to ${edge(window().end)}, ${count()} frames`} />
        </CanvasEditorControls>
      </>
    }
    case 'core.cameraAngle': {
      const wired = () => str(state(), 'wired')
      const known = () => state()['known'] !== false
      return (
        <>
          {picture(
            <CanvasAnglePicture
              horizontal={{ degrees: wired() === 'horizontal_angle' && !known() ? undefined : wired() === 'horizontal_angle' ? 120 : 45,
                fixed: wired() === 'horizontal_angle' }}
              vertical={{ degrees: wired() !== undefined && !known() ? undefined : 20, fixed: false }}
            />,
          )}
          <CanvasEditorNote tone={wired() !== undefined && !known() ? 'muted' : undefined}>
            {wired() !== undefined && !known() ? 'Not known yet'
              : wired() === 'horizontal_angle' ? 'Back right, a little above, zoom 5.0' : 'Front right, a little above, zoom 5.0'}
          </CanvasEditorNote>
        </>
      )
    }
    case 'core.curve': {
      const wired = props.example.wired?.[props.row.inputId] !== undefined
      const value = (wired ? props.example.carried?.[props.row.valueKey] ?? props.example.summaries?.[props.row.valueKey]?.value : props.example.values?.[props.row.valueKey]) as
        { interpolation?: 'linear' | 'monotone_cubic' | 'step'; points?: { position: number; value: number }[] } | undefined
      const kinds = curveEditorInterpolations(props.declared)
      const interpolation = kinds.length === 1 ? kinds[0]! : value?.interpolation ?? 'monotone_cubic'
      const points = value?.points ?? []
      const selected = num(state(), 'selected')
      const strip = (key: string): CanvasCurveStrip | undefined => {
        const colors = props.declared[key]
        return Array.isArray(colors) && colors.length === 2 && colors.every((color) => typeof color === 'string')
          ? [colors[0] as string, colors[1] as string] : undefined
      }
      const hover = state()['hover'] as { position: number; value: number } | undefined
      const inputStrip = strip('inputStrip')
      const outputStrip = strip('outputStrip')
      // The host keeps the bars only while the histogram's input has a wire.
      const histogram = props.row.histogram
      const bars = () => histogram?.connected === true ? GALLERY_HISTOGRAMS[String(state()['histogram'])] : undefined
      return (
        <>
          {picture(
            <CanvasCurvePlot points={points} sample={curveInterpolator({ interpolation, points })} step={interpolation === 'step'} selected={selected}
              disabled={wired}
              histogram={bars()}
              inputStrip={inputStrip} outputStrip={outputStrip} {...(hover ? { hover } : {})} />,
          )}
          <Show when={kinds.length > 1}>
            <CanvasEditorLine dimmed={wired}>
              <GalleryChoice label="Interpolation" value={interpolation === 'step' ? 'Step' : interpolation === 'linear' ? 'Linear' : 'Monotone cubic'} options={kinds.map((kind) => kind === 'step' ? 'Step' : kind === 'linear' ? 'Linear' : 'Monotone cubic')} />
            </CanvasEditorLine>
          </Show>
          <CanvasEditorLine dimmed={wired || selected === undefined}>
            <GalleryNumber label="Position" value={selected === undefined ? undefined : points[selected]!.position} min={0} max={1} step={0.01} precision={2} />
          </CanvasEditorLine>
          <CanvasEditorLine dimmed={wired || selected === undefined}>
            <GalleryNumber label="Value" value={selected === undefined ? undefined : points[selected]!.value} min={0} max={1} step={0.01} precision={2} />
          </CanvasEditorLine>
          {/* The Delete key on a selected point does the same; a curve keeps at least one point. */}
          <CanvasEditorButtons buttons={[{ label: 'Delete point', icon: canvasEditorIcons.remove, intent: 'remove',
            disabled: wired || selected === undefined || points.length < 2 }]} />
          {/* A curve that declares a histogram has this line, wired or not: its input's pin stands on it. */}
          <Show when={histogram !== undefined}>
            <CanvasEditorNote>Histogram</CanvasEditorNote>
          </Show>
        </>
      )
    }
    default:
      return <></>
  }
}

/** One example: the production renderer's node with each unfolded editor's controls over its space. */
/** The box the example's editors are in: its node, or the Inputs panel that shows them. */
function boxOf(scene: Scene, example: InNodeEditorExample): Pick<SceneNode, 'x' | 'y' | 'layout'> | undefined {
  if (example.place !== 'inputsPanel') return scene.nodes.find((item) => item.id === example.id)
  const panel = scene.boundaryNodes.find((bnode) => bnode.side === 'inputs')
  return panel === undefined ? undefined : boundaryFieldNode(panel)
}

export function InNodeEditorExampleCard(props: { example: InNodeEditorExample; theme: 'dark' | 'light'; registry: WidgetRegistry }) {
  let canvas!: HTMLCanvasElement
  const [scene, setScene] = createSignal<Scene>()
  const [controlHeights, setControlHeights] = createSignal<Readonly<Record<string, number>>>({})
  createEffect(() => {
    const theme = props.theme
    const example = props.example
    const heights = controlHeights()
    let disposed = false
    let renderer: CanvasRenderer | undefined
    void document.fonts.load(`${defaultTokens.fontSize}px ${defaultTokens.fontFamily}`).then(() => {
      if (disposed) return
      const tokens: DesignTokens = {
        ...defaultTokens,
        widgetEditing: 'in-row',
        widgetRowLook: 'raised-editors',
        ...canvasTypePaintForTheme(theme),
        colors: canvasColorsForTheme(theme),
      }
      const measureContext = document.createElement('canvas').getContext('2d')!
      const measure: TextMeasurer = (text, role) => {
        const title = role === 'title' || role === 'renamedTitle'
        measureContext.font = `${title ? `${canvasPaintTokens.type.semiboldWeight} ` : ''}${title ? tokens.titleFontSize : tokens.fontSize}px ${tokens.fontFamily}`
        return measureContext.measureText(text).width
      }
      const widgetMeasure = registryWidgetMeasure(props.registry, (measured) => {
        // On a backend that cannot take uploads the recorder is its one sentence.
        const noBackend = measured.viewId === 'core.audioRecord' &&
          Object.values(example.states ?? {}).some((state) => state['status'] === 'noBackend')
        const space = (example.width ?? GALLERY_NODE_WIDTH) - tokens.rowGeometry.fieldInsetX * 2 - canvasPaintTokens.node.editorSpace.pad * 2
        // The shape picture shows the picked point's x and y for a polygon, the frame ruler over time, else no rows.
        const shape = measured.viewId === 'core.shape' ? example.states?.['picture'] : undefined
        const shapeRows = shape === undefined ? undefined
          : (shape['shape'] === 'polygon' && shape['wired'] !== true) || shape['shape'] === 'points' ? 2 : num(shape, 'frames') !== undefined ? 1 : 0
        return { ...measured,
          ...(measured.viewId === 'core.regions' || measured.viewId === 'core.trim' ? { editorControls: heights['picture'] ?? 0 }
            : noBackend ? { editorControls: noBackendHeight(space) } : shapeRows !== undefined ? { editorControls: shapeRows * tokens.rowHeight } : {}) }
      })
      const built = createInNodeEditorScene(tokens, measure, widgetMeasure, example, { x: MARGIN, y: MARGIN })
      const node = boxOf(built, example)!
      canvas.style.width = `${node.layout.width + MARGIN * 2}px`
      canvas.style.height = `${node.layout.height + MARGIN * 2}px`
      renderer = new CanvasRenderer(canvas, tokens, createRegistryPainter(props.registry))
      renderer.setReducedMotion(true)
      renderer.setGridVisible(false)
      renderer.setScene(built)
      // A carried value shows on its row as the app shows it: as the wire's value, and as what the editor row reads.
      const carried = Object.fromEntries(Object.entries(example.carried ?? {}).map(([key, value]) => [key, { value }]))
      renderer.setCompanions({ [example.id]: carried })
      const summaries = Object.fromEntries(Object.entries({ ...carried, ...example.summaries }).map(([key, summary]) => {
        const kind = example.thumbnails?.[key]
        return [key, kind === undefined ? summary : { ...summary, thumbnail: thumbnailOf(kind, tokens) }]
      }))
      renderer.setEditorSummaries({ [example.id]: summaries })
      renderer.setViewport({ x: 0, y: 0, scale: 1 })
      renderer.renderNow()
      setScene(built)
      canvas.dataset.ready = `${example.id}-${theme}`
    })
    onCleanup(() => {
      disposed = true
      renderer?.dispose()
      delete canvas.dataset.ready
    })
  })
  const spaces = () => {
    const current = scene()
    const node = current === undefined ? undefined : boxOf(current, props.example)
    if (!node) return []
    return node.layout.rows
      .filter((row): row is SpaceRow => row.kind === 'editorSpace')
      .map((row) => {
        const field = node.layout.rows.find((item) => item.kind === 'widget' && item.valueKey === row.valueKey)
        return { row, node, declared: field?.kind === 'widget' ? field.spec.options : {} }
      })
  }
  return (
    <><figure class="dinkster-canvas-example">
      <div class="dinkster-canvas-example-stage">
        <canvas ref={canvas} role="img" aria-label={`${props.example.caption} in ${props.theme} theme`}
          data-testid={`in-node-editor-${props.example.id}`} />
        <Index each={spaces()}>
          {(space) => (
            <CanvasEditorSpace ref={(element) => {
              createEffect(() => {
                const { row, node } = space()
                element.style.left = `${node.x + row.inset}px`
                element.style.top = `${node.y + row.y}px`
                element.style.width = `${row.width ?? node.layout.width - row.inset * 2}px`
                element.style.height = `${row.height - defaultTokens.rowGeometry.fieldInsetY}px`
              })
            }}>
              <EditorBody row={space().row} example={props.example} declared={space().declared} measured={(height) => {
                const key = space().row.valueKey
                if (controlHeights()[key] !== height) setControlHeights({ ...controlHeights(), [key]: height })
              }} />
            </CanvasEditorSpace>
          )}
        </Index>
      </div>
      <figcaption class="dinkster-metadata">{`Card ${props.example.card}: ${props.example.caption}`}</figcaption>
    </figure><ProductScrollbar /></>
  )
}

/** Every example of the editors shown in the node, grouped by editor. */
export function InNodeEditorsGallery(props: { theme: 'dark' | 'light' }) {
  const registry = createWidgetRegistry()
  registerCoreWidgets(widgetRegistrationDoors(registry))
  const groups: readonly (readonly [string, (example: InNodeEditorExample) => boolean])[] = [
    ['The palette as color rows', (example) => example.card === 7],
    ['Folding out and back', (example) => example.card >= 8 && example.card <= 10],
    ['Audio record', (example) => example.card >= 12 && example.card <= 15],
    ['Webcam', (example) => example.card >= 16 && example.card <= 19],
    ['3D viewer', (example) => example.card >= 20 && example.card <= 26],
    ['Image comparison', (example) => example.card >= 27 && example.card <= 29],
    ['Camera angle', (example) => example.card >= 30 && example.card <= 32],
    ['Curve', (example) => example.card >= 34 && example.card <= 36],
    ['Off the node', (example) => example.card >= 37 && example.card <= 39],
    ['Curve to steps', (example) => example.card === 40],
    ['Crop', (example) => example.card === 41],
    ['Trim video', (example) => example.card === 42],
    ['Shape', (example) => example.card === 43],
    ['Boxes', (example) => example.card === 44],
  ]
  return (
    <For each={groups}>
      {([title, matches]) => (
        <ProductSection title={title}>
          <div class="dinkster-canvas-examples">
            <For each={inNodeEditorExamples.filter(matches)}>
              {(example) => <InNodeEditorExampleCard example={example} theme={props.theme} registry={registry} />}
            </For>
          </div>
        </ProductSection>
      )}
    </For>
  )
}
