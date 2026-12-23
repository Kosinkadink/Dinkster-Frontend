import { Show } from 'solid-js'
import Ellipsis from 'lucide-solid/icons/ellipsis'
import type { NodePreview } from '@dinkster/canvas'
import { ProductMenu, type ProductMenuItem } from '@dinkster/ui'
import { useAppMessage } from './locale.js'
import { createPreviewDownload } from './PreviewDownload.js'

export function MediaMore(props: {
  open?: (() => void) | undefined
  tab?: (() => void) | undefined
  download?: NodePreview['download']
  destructive?: readonly ProductMenuItem[] | undefined
}) {
  const message = useAppMessage()
  const { busy, failure, save } = createPreviewDownload(() => props.download)
  return <>
    <failure.Notice />
    <Show when={props.open || props.tab || props.download || props.destructive?.length}>
      <ProductMenu iconOnly icon={Ellipsis} fill="quiet" align="end" label={message('assets.more')} items={[
        ...(props.open ? [{ label: message('common.open'), onSelect: props.open }] : []),
        ...(props.tab ? [{ label: message('settingsDialog.openAsTab'), onSelect: props.tab }] : []),
        ...(props.download ? [{ label: message(busy() ? 'preview.downloading' : 'viewer.download'),
          onSelect: () => void save(document.activeElement as HTMLElement), disabled: busy(), showWhenDisabled: true }] : []),
        'separator', ...(props.destructive ?? []),
      ]} />
    </Show>
  </>
}
