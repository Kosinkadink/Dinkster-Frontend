import { createSignal, Show } from 'solid-js'
import X from 'lucide-solid/icons/x'
import {
  ProductButton,
  ProductIconButton,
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
  const [documents, setDocuments] = createSignal(['Sketch', 'Reference'])
  const [selectedDocument, setSelectedDocument] = createSignal('Sketch')
  return <div class="dinkster-dock-tabs-gallery"><div class="dinkster-stack">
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
    <h3 class="dinkster-dock-tabs-example-title">Documents with separate close controls</h3>
    <div class="dinkster-workflow-tabs-preview">
      <div class="tab-strip"><div class="workflow-tabs">
        <ProductTabs appearance="document" ariaLabel="Example documents"
          selectedId={selectedDocument()} onSelect={setSelectedDocument}
          tabs={documents().map((name) => ({
            id: name,
            domId: `example-document-${name}`,
            panelId: 'example-document-panel',
            label: <span class="tab-title">{name}</span>,
            trailing: <span class="tab-affordance"><ProductIconButton icon={X}
              label={`Close ${name}`} onClick={() => setDocuments((items) => items.filter((item) => item !== name))} /></span>,
          }))} />
      </div></div>
      <p id="example-document-panel" role="tabpanel" aria-labelledby={documents().length ? `example-document-${selectedDocument()}` : undefined}>
        {documents().length ? selectedDocument() : 'All documents closed'}
      </p>
    </div>
  </div></div>
}
