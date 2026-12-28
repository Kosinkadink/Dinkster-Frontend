import { formatMediaDimensions } from './media-dimensions.js'
import { createEffect, createSignal, onCleanup, Show, type JSX } from 'solid-js'
import Info from 'lucide-solid/icons/info'
import { ProductDisclosure, ProductIconButton, ProductPath, ProductPointerChoice } from '@dinkster/ui'
import { MediaFacts, mediaFormat } from './AssetMedia.js'
import { assetPlaceLabel } from './asset-browser/control-bar.js'
import { useAppMessage } from './locale.js'

export function MediaInfo(props: {
  name: string
  mediaType: string
  format?: string | undefined
  dimensions?: { width?: number; height?: number } | undefined
  source?: { width: number; height: number } | undefined
  size?: number | undefined
  duration?: number | undefined
  fps?: number | undefined
  path?: string | undefined
  place?: string | undefined
  digest?: string | undefined
  children?: JSX.Element
  onOpenChange?: (open: boolean) => void
}) {
  const message = useAppMessage()
  const [anchor, setAnchor] = createSignal<HTMLElement>()
  createEffect(() => props.onOpenChange?.(anchor() !== undefined))
  onCleanup(() => props.onOpenChange?.(false))
  const source = () => props.source && (props.source.width !== props.dimensions?.width || props.source.height !== props.dimensions?.height) ? props.source : undefined
  const savedIn = () => {
    if (props.place) return props.place
    const folders = props.path?.replace(/^mounts\//, '').split('/').slice(0, -1)
    return folders?.length ? [assetPlaceLabel(folders[0]!, message), ...folders.slice(1)].join(' / ') : ''
  }
  return <>
    <ProductIconButton icon={Info} label={message('assets.info')} aria-expanded={!!anchor()} aria-haspopup="dialog"
      onClick={event => setAnchor(anchor() ? undefined : event.currentTarget)} />
    <Show when={anchor()} keyed>{button => <ProductPointerChoice anchor={button} aria-label={message('assets.info')} data-native-text-scope
      message={<div class="asset-rail-details" data-testid="asset-rail-details">
        <dl>
          <dt>{message('viewer.fact.name')}</dt><dd>{props.name}</dd>
          <MediaFacts mediaType={props.mediaType} format={props.format ?? mediaFormat(props.mediaType)}
            dimensions={props.dimensions} size={props.size} duration={props.duration} fps={props.fps} />
          <Show when={savedIn()}>{place => <><dt>{message('viewer.fact.savedIn')}</dt><dd>{place()}</dd></>}</Show>
        </dl>
        <Show when={props.digest || props.path || props.children || source()}>
          <ProductDisclosure title={message('media.details')}>
            <dl>
              <Show when={source()}>{size => <><dt>{message('media.sourceSize')}</dt><dd>{formatMediaDimensions(size().width, size().height)}</dd></>}</Show>
              <Show when={props.path}>{path => <><dt>{message('assets.fact.virtualPath')}</dt><dd><ProductPath plain value={path()} /></dd></>}</Show>
              <Show when={props.digest}>{digest => <><dt>{message('assets.fact.digest')}</dt><dd><ProductPath plain value={digest()} /></dd></>}</Show>
            </dl>
            {props.children}
          </ProductDisclosure>
        </Show>
      </div>}
      onDismiss={() => setAnchor()} />}</Show>
  </>
}
