import { For, Show } from 'solid-js'
import { PATH_SEPARATOR } from '@dinkster/core/display-tokens'
import List from 'lucide-solid/icons/list'
import Grid2X2 from 'lucide-solid/icons/grid-2x2'
import type { CollectionSource } from '@dinkster/core'
import { ProductSegmented, ProductButton } from '@dinkster/ui'
import type { CollectionViewMode } from '../collections.js'
import { ProductSelect } from '../ProductSelect.js'
import { useAppMessage } from '../locale.js'
import Folder from 'lucide-solid/icons/folder'

export function AssetBrowserNavigation(props: {
  readonly sources: readonly CollectionSource[]
  readonly selectedId: string
  readonly select: (id: string) => void
  readonly folder: string
  readonly navigate: (path: string) => void
  readonly recursive: boolean
  readonly setRecursive?: (value: boolean) => void
  readonly hideScope?: boolean
  readonly mode: CollectionViewMode
  readonly setMode: (mode: CollectionViewMode) => void
  readonly firstLoadFailed: boolean
}) {
  const message = useAppMessage()
  const segments = () => props.folder.split('/').filter(Boolean)
  return <div class="asset-browser-navigation">
    <nav class="asset-path" aria-label={message('collection.folder.ariaLabel')}>
      <ProductSelect context="asset-source-select" testId="asset-source-select" ariaLabel={message('assets.mounts.label')}
        selectedId={props.selectedId} options={props.sources.map((source) => ({
          id: source.id, label: source.id === 'all-mounts' ? message('assets.mounts.all') : source.label, value: source.id,
        }))}
        onReselect={() => props.navigate('')}
        onSelect={(option) => { props.setRecursive?.(true); props.select(option.value) }} />
      <div><For each={segments()}>{(part, index) => <>
        <span aria-hidden="true">{PATH_SEPARATOR}</span>
        <Show when={index() < segments().length - 1} fallback={<span aria-current="page">{part}</span>}>
          <ProductButton density="panel" icon={Folder} onClick={() => props.navigate(segments().slice(0, index() + 1).join('/'))}>{part}</ProductButton>
        </Show>
      </>}</For></div>
    </nav>
    <div class="asset-view-controls">
      <Show when={props.selectedId !== 'all-mounts' && props.setRecursive !== undefined}>
        <ProductSegmented label={message('assets.depth.label')} value={String(props.recursive)} onChange={(value) => props.setRecursive?.(value === 'true')}
          options={[{ value: 'false', label: message('assets.depth.this') }, { value: 'true', label: message('assets.depth.subfolders') }]} />
      </Show>
      <Show when={!props.firstLoadFailed}><div class="asset-view-switch">
        <ProductSegmented label={message('assets.view.label')} value={props.mode} onChange={(value) => props.setMode(value as CollectionViewMode)}
          options={[{ value: 'list', label: message('assets.view.list'), icon: List }, { value: 'grid', label: message('assets.view.grid'), icon: Grid2X2 }]} />
      </div></Show>
    </div>
    <Show when={!props.hideScope && props.selectedId !== 'all-mounts' && !props.recursive}><p class="asset-scope" data-testid="asset-scope">{message('assets.scope.this')}</p></Show>
  </div>
}
