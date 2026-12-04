import { createEffect, createMemo, createSignal, Show } from 'solid-js'
import type { ExecutionState, ExecutionStatus } from '@dinkster/client'
import { parseAssetTypeId } from '@dinkster/core'
import type { LucideIcon } from 'lucide-solid'
import AudioLines from 'lucide-solid/icons/audio-lines'
import Box from 'lucide-solid/icons/box'
import CircleAlert from 'lucide-solid/icons/circle-alert'
import CircleCheck from 'lucide-solid/icons/circle-check'
import CircleX from 'lucide-solid/icons/circle-x'
import FileIcon from 'lucide-solid/icons/file'
import FileText from 'lucide-solid/icons/file-text'
import Film from 'lucide-solid/icons/film'
import ImageIcon from 'lucide-solid/icons/image'
import { ProductIcon, ProductImageUnavailable } from '@dinkster/ui'
import { ViewerImage } from './ExecutedImageViewer.js'
import { executedFiles, executedImageInventory, executionThumbnail, type ExecutedImage } from './executed-image-inventory.js'
import { isFile3dType } from './file3d-preview.js'
import type { PeekValues } from './peek-preview.js'

/** A paused video frame or image in a run row. */
export function RunThumbnail(props: { readonly url: string; readonly mediaType: string }) {
  const [failed, setFailed] = createSignal(false)
  const [ready, setReady] = createSignal(false)
  // Backend refreshes can invalidate props without changing the loaded media.
  const url = createMemo(() => props.url)
  const mediaType = createMemo(() => props.mediaType)
  createEffect(() => {
    url()
    mediaType()
    setFailed(false)
    setReady(false)
  })
  return <Show when={!failed()} fallback={<Show when={props.mediaType.startsWith('image/')}>
    <span class="run-thumbnail"><ProductImageUnavailable /></span>
  </Show>}>
    <Show when={props.mediaType.startsWith('video/')} fallback={
      <img class="run-thumbnail" data-testid="run-thumbnail" data-ready={ready()} src={props.url} alt=""
        loading="lazy" decoding="async" onLoad={() => setReady(true)} onError={() => setFailed(true)} />
    }>
      <video class="run-thumbnail" data-testid="run-thumbnail" data-ready={ready()} src={props.url}
        aria-hidden="true" muted playsinline preload="auto"
        onLoadedData={() => setReady(true)} onError={() => setFailed(true)} />
    </Show>
  </Show>
}

type OutputKind = 'video' | 'audio' | 'model' | 'image' | 'text' | 'file'

const kindIcons: Readonly<Record<OutputKind, LucideIcon>> = {
  video: Film, audio: AudioLines, model: Box, image: ImageIcon, text: FileText, file: FileIcon,
}

const mediaKind = (mediaType: string): OutputKind => {
  const [kind, subtype = ''] = mediaType.split('/')
  if (kind === 'image' || kind === 'audio' || kind === 'video') return kind
  if (kind === 'model' || /gltf|glb|obj|stl|ply|fbx|usd/.test(subtype)) return 'model'
  if (kind === 'text' || subtype === 'json') return 'text'
  return 'file'
}

/** The kind of a saved file, as its tile's icon. */
export const fileIcon = (mediaType: string): LucideIcon => kindIcons[mediaKind(mediaType)]

const typeKind = (typeId: string): OutputKind | undefined => {
  let name = parseAssetTypeId(typeId) ?? typeId
  for (let inner = /^list<(.+)>$/.exec(name); inner !== null; inner = /^list<(.+)>$/.exec(name)) name = inner[1]!
  if (name === 'VIDEO') return 'video'
  if (name === 'AUDIO') return 'audio'
  const lower = name.toLowerCase()
  if (isFile3dType(name) || /(?:^|\.)(?:model3d|splat)$/.test(lower)) return 'model'
  if (/(?:^|\.)image$/.test(lower)) return 'image'
  return name === 'STRING' ? 'text' : undefined
}

// Media outranks the pictures it may have been made from, and pictures outrank text.
const kindOrder: readonly OutputKind[] = ['video', 'audio', 'model', 'image', 'text', 'file']

/**
 * What a run made, for its icon: its saved files and final outputs, or, when
 * every node came from the cache and announced no outputs, its nodes' outputs.
 */
function runOutputKind(execution: ExecutionState): OutputKind | undefined {
  const kinds = new Set<OutputKind>(executedFiles(execution).map((file) => mediaKind(file.mediaType)))
  const typeIds = (outputs: readonly Readonly<Record<string, unknown>>[]) => {
    for (const ports of outputs) {
      for (const descriptor of Object.values(ports)) {
        const typeId = typeof descriptor === 'object' && descriptor !== null ? (descriptor as { typeId?: unknown }).typeId : undefined
        const kind = typeof typeId === 'string' ? typeKind(typeId) : undefined
        if (kind !== undefined) kinds.add(kind)
      }
    }
  }
  typeIds(Object.values(execution.outputs))
  if (kinds.size === 0) typeIds(Object.values(execution.nodes).map((node) => node.outputs ?? {}))
  return kindOrder.find((kind) => kinds.has(kind))
}

/** How a run ended, for a square with nothing else to show. */
export const runStatusIcon = (status: ExecutionStatus): LucideIcon =>
  status === 'completed' ? CircleCheck : status === 'cancelled' ? CircleX : CircleAlert

/**
 * The leading square of a finished run: its first picture with a count of the
 * outputs after it, or an icon for the kind of output when it made no picture.
 */
export function RunSquare(props: {
  readonly picture?: ExecutedImage | { readonly url: string; readonly mediaType: string } | undefined
  readonly more?: number | undefined
  readonly icon: LucideIcon
  readonly status: ExecutionStatus
}) {
  const [failed, setFailed] = createSignal(false)
  createEffect(() => { props.picture; setFailed(false) })
  return <>
    <Show when={props.picture} fallback={
      <span class="run-row-thumbnail-icon" data-status={props.status}><ProductIcon icon={props.icon} /></span>
    }>{(picture) => {
      const image = picture()
      return 'load' in image && image.load !== undefined
        ? <Show when={!failed()} fallback={<ProductImageUnavailable />}>
            <ViewerImage image={image} alt="" onError={() => setFailed(true)} />
          </Show>
        : <RunThumbnail url={image.url} mediaType={image.mediaType} />
    }}</Show>
    <Show when={(props.more ?? 0) > 0}>
      <span class="run-row-thumbnail-count" data-testid="run-thumbnail-count">+{props.more}</span>
    </Show>
  </>
}

/** A finished run's square from what it made, counted the way its opened row lists pictures and files. */
export function ExecutionSquare(props: {
  readonly execution: ExecutionState
  readonly assetUrl: (digest: string) => string
  readonly values: PeekValues | undefined
}) {
  const images = createMemo(() => executedImageInventory(props.execution, {
    assetUrlForExecution: (_ref, digest) => props.assetUrl(digest), values: props.values,
  }))
  const total = () => images().length + executedFiles(props.execution).length
  const picture = createMemo(() => {
    const saved = executionThumbnail(props.execution)
    return saved === undefined ? images()[0] : { url: props.assetUrl(saved.digest), mediaType: saved.mediaType }
  })
  // A failed run keeps its alert unless it still made a picture.
  const icon = createMemo(() => {
    const kind = props.execution.status === 'error' ? undefined : runOutputKind(props.execution)
    return kind === undefined ? runStatusIcon(props.execution.status) : kindIcons[kind]
  })
  return <RunSquare picture={picture()} more={total() - 1} status={props.execution.status} icon={icon()} />
}
