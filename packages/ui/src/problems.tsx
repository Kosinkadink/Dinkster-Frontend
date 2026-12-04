import { For, Show } from 'solid-js'
import type { LucideIcon } from 'lucide-solid'
import { ProductButton, ProductSegmented } from './controls.js'
import { ProductContextMenu } from './menu.js'
import { ProblemLines, type ProblemBoxViewLine } from './problem-box.js'
import { ProductPanelMessage } from './messages.js'
import { ProductMessageText } from './name-chip.js'
import { messagePlainText, type MessageParts } from '@dinkster/core'

export interface ProductProblemBlock {
  readonly key: string
  /** The node's name; a subgraph node is named as a subgraph. */
  readonly title: string | MessageParts
  /** Where the node is, such as its subgraph; its marked names are drawn as names. */
  readonly context?: string | MessageParts
  readonly detail?: string
  readonly lines: readonly ProblemBoxViewLine[]
}

/** Node-sized problem groups use exactly the lines drawn in the node's box. */
export function ProductProblems(props: {
  readonly label: string
  readonly scope: 'workflow' | 'selection'
  readonly workflowLabel: string
  readonly selectionLabel: string
  readonly emptyLabel: string
  readonly showOnCanvasLabel: string
  readonly copyDetailsLabel: string
  readonly blocks: readonly ProductProblemBlock[]
  readonly fixAll?: { readonly label: string; readonly icon?: LucideIcon | undefined; readonly run: () => void } | undefined
  readonly onScopeChange: (scope: 'workflow' | 'selection') => void
  readonly onActivate: (block: ProductProblemBlock) => void
  readonly onCopyDetails: (block: ProductProblemBlock) => void
  readonly onAction: (block: ProductProblemBlock, line: ProblemBoxViewLine, action: string) => void
}) {
  return <div class="dinkster-problems">
    <div class="dinkster-problems-toolbar">
      <ProductSegmented label={props.label} value={props.scope} options={[
        { value: 'workflow', label: props.workflowLabel },
        { value: 'selection', label: props.selectionLabel },
      ]} onChange={(value) => props.onScopeChange(value as 'workflow' | 'selection')} />
      <Show when={props.fixAll}>{(action) => <ProductButton icon={action().icon} fill="outline" onClick={action().run}>{action().label}</ProductButton>}</Show>
    </div>
    <Show when={props.blocks.length > 0} fallback={<Show when={props.emptyLabel}><ProductPanelMessage message={props.emptyLabel} /></Show>}>
      <For each={props.blocks.map((block) => block.key)}>{(key) => {
        const block = () => props.blocks.find((candidate) => candidate.key === key)!
        return <ProductContextMenu
          label={messagePlainText(block().title)}
          onActivate={() => props.onActivate(block())}
          items={[
            { label: props.showOnCanvasLabel, onSelect: () => props.onActivate(block()) },
            { label: props.copyDetailsLabel, onSelect: () => props.onCopyDetails(block()) },
          ]}>
          <div class="dinkster-problem-block" data-key={key}>
            <div class="dinkster-problem-block-heading"><strong><ProductMessageText parts={block().title} /></strong><Show when={block().context}>{(context) => <span><ProductMessageText parts={context()} /></span>}</Show><Show when={block().detail}>{(detail) => <span>{detail()}</span>}</Show></div>
            <ProblemLines lines={block().lines} onAction={(line, action) => props.onAction(block(), line, action)} />
          </div>
        </ProductContextMenu>
      }}</For>
    </Show>
  </div>
}
