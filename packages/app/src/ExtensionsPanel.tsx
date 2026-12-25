import type { ComponentProps } from 'solid-js'
import Blocks from 'lucide-solid/icons/blocks'
import type { PanelDescriptor } from './panels.js'
import type { Diagnostic, PackStatus, ReadonlySignal } from '@dinkster/core'
import { createMemo, Index, Show } from 'solid-js'
import { ProductFieldError, ProductPanelMessage, ProductSwitch, ProductButton, ProductScrollbar } from '@dinkster/ui'
import { useAppMessage } from './locale.js'
import { useSignal } from './solid-adapter.js'
import CircleAlert from 'lucide-solid/icons/circle-alert'

interface ExtensionManagementHost {
  readonly changed: ReadonlySignal<number>
  packs(): readonly PackStatus[]
  setPackEnabled(packId: string, enabled: boolean): void
  setContributionEnabled(contributionId: string, enabled: boolean): void
}

const FEATURE_GROUPS = [
  { label: 'extensions.kind.nodeFields', kinds: ['widgetKind', 'widgetView'] },
  { label: 'extensions.kind.previews', kinds: ['previewRenderer'] },
  { label: 'extensions.kind.editors', kinds: ['editor', 'editorBinding', 'textEditorExtension'] },
  { label: 'extensions.kind.nodes', kinds: ['virtualNode', 'nodeDecoration'] },
  { label: 'extensions.kind.canvas', kinds: ['canvasLayer'] },
  { label: 'extensions.kind.panels', kinds: ['panel'] },
  { label: 'extensions.kind.menus', kinds: ['menu'] },
  { label: 'extensions.kind.commands', kinds: ['command'] },
  { label: 'extensions.kind.shortcuts', kinds: ['keybinding'] },
  { label: 'extensions.kind.settings', kinds: ['setting'] },
  { label: 'extensions.kind.search', kinds: ['searchProvider'] },
  { label: 'extensions.kind.other', kinds: ['hostUi', 'eventConsumer'] },
] as const

function extensionDisplayName(id: string): string {
  const words = id.split('.').at(-1)!.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function ExtensionsPanel(props: {
  readonly host: ExtensionManagementHost
  readonly showProblem?: (diagnostic: Diagnostic) => void
}) {
  const message = useAppMessage()
  const changed = useSignal(props.host.changed)
  const packs = createMemo(() => {
    changed()
    return props.host.packs().filter((pack) => pack.contributions.length > 0)
  })
  const failure = (diagnostic?: Diagnostic) => <div class="extension-failure">
    <ProductFieldError>{message('extensions.couldNotStart')}</ProductFieldError>
    <Show when={diagnostic}>{(entry) => <Show when={Boolean(props.showProblem)}>
      <ProductButton density="panel" icon={CircleAlert} onClick={() => props.showProblem?.(entry())}>{message('extensions.showProblems')}</ProductButton>
    </Show>}</Show>
  </div>
  return <><div class="rail-panel-body extensions-panel" data-testid="extensions-panel">
    <Show when={packs().length > 0} fallback={<ProductPanelMessage tone="empty" testId="extensions-empty" message={message('extensions.empty')} />}>
      <div class="extension-pack-list">
        <Index each={packs()}>{(pack) => {
          const name = () => pack().manifest.displayName ?? extensionDisplayName(pack().manifest.id)
          const groups = createMemo(() => FEATURE_GROUPS.map((group) => ({
            label: group.label,
            contributions: pack().contributions.filter((feature) => group.kinds.some((kind) => kind === feature.decl.category)),
          })).filter((group) => group.contributions.length > 0))
          return <section class="extension-pack" data-testid="extension-pack" data-pack={pack().manifest.id} aria-label={name()}>
            <div class="extension-row">
              <strong>{name()}</strong>
              <Show when={pack().registered}>
                <Show when={!pack().policyBlocked} fallback={<span class="extension-policy">{message('extensions.policyOff')}</span>}>
                  <ProductSwitch testId="extension-pack-toggle" label={message('extensions.action.enablePack', { id: name() })} checked={pack().enabled}
                    onChange={(enabled) => props.host.setPackEnabled(pack().manifest.id, enabled)} />
                </Show>
              </Show>
            </div>
            <Show when={pack().registered} fallback={failure(pack().diagnostics.find((diagnostic) => diagnostic.severity === 'error'))}>
              <Show when={pack().enabled && !pack().policyBlocked}>
                <Index each={groups()}>{(group) => <div class="extension-features">
                  <Show when={groups().length > 1}><p class="extension-kind">{message(group().label)}</p></Show>
                  <Index each={group().contributions}>{(contribution) => {
                    const label = () => contribution().decl.label ?? extensionDisplayName(contribution().decl.id)
                    const diagnostic = () => pack().diagnostics.find((entry) => entry.message.includes(`'${contribution().decl.id}'`))
                    return <div data-testid="extension-contribution" data-contribution={contribution().decl.id}
                      data-active={contribution().active}>
                      <div class="extension-row">
                        <span>{label()}</span>
                        <Show when={!contribution().policyBlocked} fallback={<span class="extension-policy">{message('extensions.policyOff')}</span>}>
                          <ProductSwitch testId="extension-contribution-toggle" label={message('extensions.action.enableContribution', { id: label() })} checked={contribution().enabled}
                            onChange={(enabled) => props.host.setContributionEnabled(contribution().decl.id, enabled)} />
                        </Show>
                      </div>
                      <Show when={contribution().enabled && !contribution().policyBlocked && !contribution().active}>
                        {failure(diagnostic())}
                      </Show>
                    </div>
                  }}</Index>
                </div>}</Index>
              </Show>
            </Show>
          </section>
        }}</Index>
      </div>
    </Show>
  </div><ProductScrollbar /></>
}

export function extensionsPanel(context: {
  message: (key: string) => string
  props: () => ComponentProps<typeof ExtensionsPanel>
}): PanelDescriptor {
  return {
    id: 'extensions',
    get title() { return context.message('shell.panel.extensions.title') },
    icon: Blocks,
    placement: 'dock',
    allowedPlacements: ['dock', 'rail', 'bottom', 'floating', 'window'],
    order: 20,
    toggleTestId: 'extensions-toggle',
    component: () => <ExtensionsPanel {...context.props()} />,
  }
}
