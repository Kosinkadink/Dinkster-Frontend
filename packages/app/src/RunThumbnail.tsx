import { createEffect, createMemo, createSignal, Show } from 'solid-js'
import { assetRenditionUrl, type DinksterConnection, type ExecutionState, type ExecutionStatus } from '@dinkster/client'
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
import { ProductIcon, ProductImage, ProductImageUnavailable } from '@dinkster/ui'
import { ViewerImage } from './ExecutedImageViewer.js'
import { executedFiles, executedImageInventory, executionThumbnail, type ExecutedImage } from './executed-image-inventory.js'
import { isFile3dType } from './file3d-preview.js'
import type { PeekValues } from './peek-preview.js'
import { useAsset } from './asset-view.js'
import { assetThumbnail, runAssetImages } from './run-asset-images.js'

/** A pure image renderer for the component gallery. Engine displays use access-bound images. */
export function RunThumbnail(props: { readonly url: string; readonly mediaType: string }) {
  return <ProductImage place="run" src={props.mediaType.startsWith('video/') ? assetRenditionUrl(props.url, 'thumbnail') : props.url}
    sourceKey={props.mediaType} alt="" draggable fallback={<span class="run-thumbnail"><ProductImageUnavailable /></span>} />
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
  readonly picture?: ExecutedImage | undefined
  readonly more?: number | undefined
  readonly icon: LucideIcon
  readonly status: ExecutionStatus
}) {
  const [failed, setFailed] = createSignal(false)
  createEffect(() => { props.picture; setFailed(false) })
  return <>
    <Show when={props.picture} keyed fallback={
      <span class="run-row-thumbnail-icon" data-status={props.status}><ProductIcon icon={props.icon} /></span>
    }>{(image) => (
      <Show when={!failed()} fallback={<ProductImageUnavailable />}>
        <ViewerImage image={image} place="run" alt="" onError={() => setFailed(true)} />
      </Show>
    )}</Show>
    <Show when={(props.more ?? 0) > 0}>
      <span class="run-row-thumbnail-count" data-testid="run-thumbnail-count">+{props.more}</span>
    </Show>
  </>
}

/** Keep mounted batch tiles through job hydration and unrelated library updates.
 * The same execution under a different principal must use the new values client. */
export function runPictures(read: () => { execution: ExecutionState; values: PeekValues | undefined; connection: DinksterConnection | undefined }) {
  const inventory = createMemo(() => {
    const { execution, values, connection } = read()
    const images = runAssetImages(executedImageInventory(execution, { assetUrlForExecution: () => '', values }), connection)
    return { images, values }
  }, undefined, {
    equals: (a, b) => a?.values === b.values && a?.images.length === b.images.length &&
      b.images.every((image, index) => image.key === a.images[index]?.key),
  })
  return () => inventory().images
}

/** A finished run's square from what it made, counted the way its opened row lists pictures and files. */
export function ExecutionSquare(props: {
  readonly execution: ExecutionState
  readonly connection: DinksterConnection | undefined
  readonly values: PeekValues | undefined
}) {
  const images = runPictures(() => props)
  const total = () => images().length + executedFiles(props.execution).length
  const picture = createMemo(() => {
    const saved = executionThumbnail(props.execution)
    const asset = saved && props.connection && useAsset(props.connection, saved.digest)
    return saved === undefined ? images()[0] : asset ? assetThumbnail(asset, saved.mediaType) : undefined
  }, undefined, { equals: (a, b) => a?.asset !== undefined ? a.key === b?.key : a === b })
  // A failed run keeps its alert unless it still made a picture.
  const icon = createMemo(() => {
    const kind = props.execution.status === 'error' ? undefined : runOutputKind(props.execution)
    return kind === undefined ? runStatusIcon(props.execution.status) : kindIcons[kind]
  })
  return <RunSquare picture={picture()} more={total() - 1} status={props.execution.status} icon={icon()} />
}
