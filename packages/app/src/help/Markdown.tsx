import { For, Match, Show, Switch, createEffect, createSignal, type JSX } from 'solid-js'
import { ProductCommandBlock, ProductScrollbar } from '@dinkster/ui'
import { t } from '@dinkster/core'
import { SPACED_DASH } from '@dinkster/core/display-tokens'
import { VideoPreview } from '../VideoPreview.js'
import type { VideoPlaybackState } from '../video-preview.js'
import type { MarkdownBlock, MarkdownInline } from './markdownParser.js'

export interface MarkdownAssets {
  readonly [source: string]: {
    readonly url?: string
    readonly digest?: string
    readonly mediaType: string
    readonly pending?: boolean
    readonly width?: number
    readonly height?: number
  }
}

const mediaSettled = (source: string, assets: MarkdownAssets): boolean => {
  const asset = assets[source]
  return asset?.pending !== true || (asset.mediaType.startsWith('image/') && asset.width !== undefined && asset.height !== undefined)
}

const applyMediaDimensions = (element: HTMLElement, asset: () => MarkdownAssets[string] | undefined): void => {
  createEffect(() => {
    const size = asset()
    element.style.width = size?.width === undefined ? '' : `${size.width}px`
    element.style.setProperty('--help-media-ratio', size?.width === undefined ? 'auto' : `${size.width} / ${size.height}`)
  })
}

const inlineSettled = (value: MarkdownInline, assets: MarkdownAssets): boolean => {
  if (value.kind === 'image') return mediaSettled(value.asset, assets)
  return !('children' in value) || value.children.every((child) => inlineSettled(child, assets))
}

const blockSettled = (value: MarkdownBlock, assets: MarkdownAssets): boolean => {
  switch (value.kind) {
    case 'media': return mediaSettled(value.asset, assets)
    case 'heading': case 'paragraph': return value.children.every((child) => inlineSettled(child, assets))
    case 'quote': return value.children.every((child) => blockSettled(child, assets))
    case 'list': return value.items.every((item) => item.children.every((child) => blockSettled(child, assets)))
    case 'table': return [value.head, ...value.rows].every((row) => row.every((cell) => cell.every((child) => inlineSettled(child, assets))))
    case 'code': return true
  }
}

const Inline = (props: { readonly value: MarkdownInline; readonly assets: MarkdownAssets }): JSX.Element => (
  <Switch>
    <Match when={props.value.kind === 'text' ? props.value : undefined}>{(value) => value().text}</Match>
    <Match when={props.value.kind === 'code' ? props.value : undefined}>{(value) => <code>{value().text}</code>}</Match>
    <Match when={props.value.kind === 'emphasis' ? props.value : undefined}>{(value) => <em><Inlines values={value().children} assets={props.assets} /></em>}</Match>
    <Match when={props.value.kind === 'strong' ? props.value : undefined}>{(value) => <strong><Inlines values={value().children} assets={props.assets} /></strong>}</Match>
    <Match when={props.value.kind === 'link' ? props.value : undefined}>{(value) => (
      <a href={value().href} target={value().href.startsWith('https:') ? '_blank' : undefined} rel={value().href.startsWith('https:') ? 'noreferrer' : undefined}>
        <Inlines values={value().children} assets={props.assets} />
      </a>
    )}</Match>
    <Match when={props.value.kind === 'image' ? props.value : undefined}>{(value) => {
      const asset = () => props.assets[value().asset]
      const image = () => {
        return asset()?.url !== undefined && asset()?.mediaType.startsWith('image/') === true ? asset() : undefined
      }
      return <Switch fallback={<span>{value().alt}</span>}><Match when={asset()}>
        <span class="dinkster-markdown-media" aria-busy={asset()?.pending === true} data-sized={asset()?.width !== undefined}
          ref={(element) => applyMediaDimensions(element, asset)}>
          <Switch fallback={<span>{value().alt}{SPACED_DASH}{t(asset()?.pending ? 'nodeHelp.state.loadingMedia' : 'nodeHelp.state.mediaError')}</span>}>
            <Match when={image()}>{(resolved) => <img src={resolved().url} alt={value().alt} width={resolved().width} height={resolved().height} />}</Match>
          </Switch>
        </span>
      </Match></Switch>
    }}</Match>
  </Switch>
)

const Inlines = (props: { readonly values: readonly MarkdownInline[]; readonly assets: MarkdownAssets }): JSX.Element => (
  <For each={props.values}>{(value, index) => <Show when={props.values.slice(0, index()).every((previous) => inlineSettled(previous, props.assets))}>
    <Inline value={value} assets={props.assets} />
  </Show>}</For>
)

const Block = (props: { readonly value: MarkdownBlock; readonly assets: MarkdownAssets; readonly playback?: ((source: string) => VideoPlaybackState) | undefined }): JSX.Element => (
  <Switch>
    <Match when={props.value.kind === 'heading' ? props.value : undefined}>{(value) => {
      const children = () => {
        return <Inlines values={value().children} assets={props.assets} />
      }
      return <Switch>
        <Match when={value().depth === 1}><h1>{children()}</h1></Match>
        <Match when={value().depth === 2}><h2>{children()}</h2></Match>
        <Match when={value().depth === 3}><h3>{children()}</h3></Match>
        <Match when={value().depth === 4}><h4>{children()}</h4></Match>
        <Match when={value().depth === 5}><h5>{children()}</h5></Match>
        <Match when={value().depth === 6}><h6>{children()}</h6></Match>
      </Switch>
    }}</Match>
    <Match when={props.value.kind === 'paragraph' ? props.value : undefined}>{(value) => <p><Inlines values={value().children} assets={props.assets} /></p>}</Match>
    <Match when={props.value.kind === 'code' ? props.value : undefined}>{(value) => <Switch fallback={<><pre><code data-language={value().language || undefined}>{value().text}</code></pre><ProductScrollbar /></>}>
      <Match when={['sh', 'shell', 'bash', 'zsh', 'console', 'powershell', 'pwsh', 'cmd', 'bat'].includes(value().language?.toLowerCase() ?? '')}>
        <ProductCommandBlock value={value().text} />
      </Match>
    </Switch>}</Match>
    <Match when={props.value.kind === 'quote' ? props.value : undefined}>{(value) => <blockquote><Blocks values={value().children} assets={props.assets} playback={props.playback} /></blockquote>}</Match>
    <Match when={props.value.kind === 'list' ? props.value : undefined}>{(value) => (
      <Switch>
        <Match when={value().ordered}><ol start={value().start}><For each={value().items}>{(item, index) => <Show when={value().items.slice(0, index()).every((previous) => previous.children.every((child) => blockSettled(child, props.assets)))}><li><Blocks values={item.children} assets={props.assets} playback={props.playback} /></li></Show>}</For></ol></Match>
        <Match when={!value().ordered}><ul><For each={value().items}>{(item, index) => <Show when={value().items.slice(0, index()).every((previous) => previous.children.every((child) => blockSettled(child, props.assets)))}><li><Blocks values={item.children} assets={props.assets} playback={props.playback} /></li></Show>}</For></ul></Match>
      </Switch>
    )}</Match>
    {/* Table rows share column widths, so an unknown image holds the table as one layout. */}
    <Match when={props.value.kind === 'table' ? props.value : undefined}>{(value) => <Show when={blockSettled(value(), props.assets)}><table><thead><tr><For each={value().head}>{(cell) => <th><Inlines values={cell} assets={props.assets} /></th>}</For></tr></thead><tbody><For each={value().rows}>{(row) => <tr><For each={row}>{(cell) => <td><Inlines values={cell} assets={props.assets} /></td>}</For></tr>}</For></tbody></table></Show>}</Match>
    <Match when={props.value.kind === 'media' ? props.value : undefined}>{(value) => {
      const [preferences, setPreferences] = createSignal({ autoplay: false, muted: false, loop: false })
      const asset = () => props.assets[value().asset]
      const video = () => asset()?.url !== undefined && asset()?.mediaType.startsWith('video/') === true ? asset() : undefined
      const poster = () => {
        const resolved = value().poster === undefined ? undefined : props.assets[value().poster!]
        return resolved?.mediaType.startsWith('image/') === true ? resolved.url : undefined
      }
      return <Switch fallback={<p>{value().caption ?? value().asset}</p>}><Match when={asset()}>
        <figure><div class="dinkster-markdown-video" aria-busy={asset()?.pending === true}
          ref={(element) => applyMediaDimensions(element, asset)}>
          <Switch fallback={<span>{t(asset()?.pending ? 'nodeHelp.state.loadingMedia' : 'nodeHelp.state.mediaError')}</span>}>
            <Match when={video()}>{(resolved) => <VideoPreview media={{ kind: 'video', src: resolved().url!, mime: resolved().mediaType }} playback={props.playback?.(resolved().digest ?? resolved().url!)} poster={poster()} preferences={preferences()} onPreferences={setPreferences} />}</Match>
          </Switch>
        </div><Show when={mediaSettled(value().asset, props.assets)}><Switch><Match when={value().caption}>{(caption) => <figcaption>{caption()}</figcaption>}</Match></Switch></Show></figure>
      </Match></Switch>
    }}</Match>
  </Switch>
)

const Blocks = (props: { readonly values: readonly MarkdownBlock[]; readonly assets: MarkdownAssets; readonly playback?: ((source: string) => VideoPlaybackState) | undefined }): JSX.Element => (
  <For each={props.values}>{(value, index) => <Show when={props.values.slice(0, index()).every((previous) => blockSettled(previous, props.assets))}>
    <Block value={value} assets={props.assets} playback={props.playback} />
  </Show>}</For>
)

export const Markdown = (props: { readonly blocks: readonly MarkdownBlock[]; readonly assets?: MarkdownAssets; readonly playback?: ((source: string) => VideoPlaybackState) | undefined }): JSX.Element => (
  <div class="dinkster-markdown"><Blocks values={props.blocks} assets={props.assets ?? {}} playback={props.playback} /></div>
)
