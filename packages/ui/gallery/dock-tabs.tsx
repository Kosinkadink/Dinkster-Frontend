import { createSignal, Show } from 'solid-js'
import X from 'lucide-solid/icons/x'
import {
  ProductButton,
  ProductIconButton,
  ProductSection,
  ProductTabs,
  type ProductTab,
} from '../src/index.js'

const tabs: readonly ProductTab[] = [
  { id: 'problems', label: 'Problems', panel: 'Workflow problems appear here.' },
  { id: 'assets', label: 'Assets', panel: 'Files available to the workflow appear here.' },
  { id: 'runs', label: 'Runs', panel: 'Workflow runs appear here.' },
  { id: 'connections', label: 'Connections', disabled: true, panel: 'Connections are unavailable in this example.' },
]

export function DockTabsGallery() {
  const [closed, setClosed] = createSignal(false)
  const [dragging, setDragging] = createSignal(true)
  return <div class="dinkster-dock-tabs-gallery"><ProductSection title="Side or bottom panel tabs">
    <p class="dinkster-description">These tabs switch a side or bottom panel. Workflow and page tabs use their own editor strip. Point at a tab, or use Tab and the arrow keys to inspect pointer and keyboard states.</p>
    <h3 class="dinkster-dock-tabs-example-title">Selected, unselected and disabled</h3>
    <div class="dinkster-dock-tabs-example" data-testid="dock-tabs-default">
      <Show when={!closed()} fallback={<ProductButton onClick={() => setClosed(false)}>Open panel</ProductButton>}>
        <ProductTabs
          class="dock-zone-tabs"
          ariaLabel="Example side panel"
          tabs={tabs}
          defaultSelectedId="problems"
          trailing={<ProductIconButton label="Close panel" icon={X} onClick={() => setClosed(true)} />}
        />
      </Show>
    </div>
    <h3 class="dinkster-dock-tabs-example-title">More tabs than fit</h3>
    <div class="dinkster-dock-tabs-example" data-overflow data-testid="dock-tabs-overflow">
      <ProductTabs
        class="dock-zone-tabs"
        ariaLabel="Example bottom panel"
        tabs={[...tabs, { id: 'activity', label: 'Activity', panel: 'Recent activity appears here.' }]}
        trailing={<ProductIconButton label="Close bottom panel" icon={X} disabled />}
      />
    </div>
    <h3 class="dinkster-dock-tabs-example-title">A slot while dragging a tab</h3>
    <ProductButton onClick={() => setDragging(!dragging())}>{dragging() ? 'Finish drag' : 'Show drag slot'}</ProductButton>
    <div class="dinkster-dock-tabs-example" data-drag data-testid="dock-tabs-drag">
      <ProductTabs
        class="dock-zone-tabs"
        ariaLabel="Panel tab drag example"
        tabs={tabs}
        selectedId="problems"
        onSelect={() => undefined}
        draggedId={dragging() ? 'assets' : undefined}
        dropSlot={dragging() ? { beforeId: 'runs' } : undefined}
        trailing={<ProductIconButton label="Close drag example" icon={X} disabled />}
      />
    </div>
  </ProductSection></div>
}
