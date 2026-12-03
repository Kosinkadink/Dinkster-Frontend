/**
 * Names inside messages. A node's name is bold. An input is a small neutral
 * chip with its pin dot in front of the name, an output the same chip with the
 * dot at the end, and anything else a message names (a subgraph, a workflow)
 * the same chip with that thing's icon in front. No word says what the name
 * is; the look does.
 */
import { For, Show, type JSX } from 'solid-js'
import { Icon as LucideBaseIcon, type IconNode } from 'lucide-solid'
import Workflow from 'lucide-solid/icons/workflow'
import { defaultTokens, SUBGRAPH_ICON, typeColor } from '@dinkster/canvas'
import { cardinalityOf, typeExprFromTypeId, type MessageName, type MessageParts } from '@dinkster/core'

export type ProductNameChipKind = Exclude<MessageName['kind'], 'node'>

export function ProductNameChip(props: {
  readonly kind: ProductNameChipKind
  readonly name: string
  /** Canonical type id of an input or output; without it the pin dot is neutral. */
  readonly type?: string | undefined
  /** A field drawn without a pin shows no dot. */
  readonly pinless?: boolean | undefined
}) {
  const dot = () => {
    const type = props.type
    const list = type !== undefined && cardinalityOf(typeExprFromTypeId(type)) === 'list'
    const fill = type === undefined ? 'currentColor' : typeColor(defaultTokens, type)
    return <svg class="dinkster-name-chip-dot" data-shape={list ? 'diamond' : 'circle'} viewBox="0 0 8 8" aria-hidden="true">
      <Show when={list} fallback={<circle cx="4" cy="4" r="4" fill={fill} />}><path d="M4 0 8 4 4 8 0 4Z" fill={fill} /></Show>
    </svg>
  }
  return <span class="dinkster-name-chip" data-kind={props.kind} data-testid="name-chip">
    <Show when={props.kind === 'input' && props.pinless !== true}>{dot()}</Show>
    <Show when={props.kind === 'subgraph'}><LucideBaseIcon class="dinkster-name-chip-icon" iconNode={SUBGRAPH_ICON as IconNode} aria-hidden="true" /></Show>
    <Show when={props.kind === 'workflow'}><Workflow class="dinkster-name-chip-icon" aria-hidden="true" /></Show>
    <span class="dinkster-name-chip-text">{props.name}</span>
    <Show when={props.kind === 'output'}>{dot()}</Show>
  </span>
}

export function ProductNodeName(props: { readonly name: string }) {
  return <strong class="dinkster-node-name" data-testid="node-name">{props.name}</strong>
}

/**
 * A message's text with its marked names drawn as names. `text` draws each
 * plain run, so a surface can keep its own treatment of unmarked text.
 */
export function ProductMessageText(props: {
  readonly parts: string | MessageParts
  readonly text?: (run: string) => JSX.Element
}) {
  const parts = (): MessageParts => typeof props.parts === 'string' ? [props.parts] : props.parts
  return <For each={parts()}>{(part) => typeof part === 'string'
    ? props.text?.(part) ?? part
    : part.kind === 'node' ? <ProductNodeName name={part.text} />
    : <ProductNameChip kind={part.kind} name={part.text} type={part.type} pinless={part.pinless} />}</For>
}
