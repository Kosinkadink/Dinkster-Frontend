import { createSignal, onCleanup, onMount, Show } from 'solid-js'
import { canvasPaintTokens, defaultTokens, drawMinimapGraph } from '@dinkster/canvas'
import {
  attachDomTooltips,
  ProductButton,
  ProductDialog,
  ProductField,
  ProductPath,
  ProductPathInput,
  ProductProjectFacts,
  ProductProjectsView,
  ProductSection,
  ProductSelect,
  ProductTooltip,
  TooltipController,
  type DomTooltipTarget,
} from '../src/index.js'

export function TooltipsGallery() {
  let root!: HTMLDivElement
  const [dialog, setDialog] = createSignal(false)
  const [folder, setFolder] = createSignal('/home/sam/workspaces/generation-projects/shared-installations/dinkster/nightly')
  const [destination, setDestination] = createSignal('/studio/client-projects/retained-source-footage/portrait-session/archive/checkpoints')
  const controller = new TooltipController()
  const [tip, setTip] = createSignal(controller.visible)
  controller.register({
    id: 'gallery.dom',
    resolve(target, options) {
      const dom = target as Partial<DomTooltipTarget>
      if (dom.kind !== 'dom') return undefined
      const picture = dom.element?.hasAttribute('data-tooltip-picture') ? (() => {
        const canvas = document.createElement('canvas')
        const width = canvasPaintTokens.minimap.fallbackWidth * 1.25
        const height = canvasPaintTokens.minimap.fallbackHeight * 1.25
        canvas.width = width
        canvas.height = height
        drawMinimapGraph(canvas.getContext('2d')!, { width, height, tokens: defaultTokens, nodes: [
          { x: 0, y: 0, width: 180, height: 100 },
          { x: 260, y: 100, width: 180, height: 160 },
        ] })
        return { src: canvas.toDataURL(), width, height }
      })() : undefined
      return dom.label || picture ? {
        lines: dom.label ? [dom.label] : [],
        ...(picture === undefined ? {} : { picture }),
        ...(dom.shortcut ? { shortcut: dom.shortcut } : {}),
        ...(options.detailed && dom.detail ? { detail: dom.detail } : {}),
      } : undefined
    },
  })
  onMount(() => {
    const detach = attachDomTooltips(root, controller)
    const unsubscribe = controller.subscribe(() => setTip(controller.visible))
    onCleanup(() => { detach(); unsubscribe(); controller.hide() })
  })
  return (
    <div ref={root}>
      <ProductSection title="Tooltips">
        <p class="dinkster-description">Hover or focus a control with Tab. Hold Alt for details; Escape dismisses the tooltip.</p>
        <div class="dinkster-actions">
          <ProductButton data-tooltip-label="Open the selected workflow" data-tooltip-shortcut="Ctrl+O">Workflow</ProductButton>
          <ProductButton data-tooltip-label="This description wraps to the available width without covering the control it describes. The same tooltip renderer serves DOM controls and painted canvas targets.">Long description</ProductButton>
          <ProductButton data-tooltip-label="Memory currently in use" data-tooltip-detail="Includes loaded models and the current execution.|Values refresh as execution changes.">Memory details</ProductButton>
          <ProductButton data-tooltip-label="Workflow overview" data-tooltip-picture=""><span data-tooltip-visible-label>Workflow overview</span></ProductButton>
        </div>
      </ProductSection>
      <ProductSection title="Folder paths">
        <ProductProjectsView>
        <ProductProjectFacts label="Folder paths" columns={[
          [
            { label: 'Long path', value: <ProductPath value="/home/sam/workspaces/generation-projects/shared-installations/dinkster/nightly" /> },
            { label: 'Windows', value: <ProductPath value={'C:\\Users\\sam\\workspaces\\shared-installations\\dinkster\\models'} /> },
          ],
          [
            { label: 'Short path', value: <ProductPath value="/dk" /> },
            { label: 'Long folder', value: <ProductPath value="/models/this-destination-folder-name-is-longer-than-the-disclosure-on-small-screens-and-still-needs-to-be-copied-in-full" /> },
          ],
        ]} />
        </ProductProjectsView>
        <ProductField label="Editable folder">{(attributes) =>
          <ProductPathInput {...attributes} value={folder()} onInput={(event) => setFolder(event.currentTarget.value)} />
        }</ProductField>
        <ProductField label="Folder choices">{(attributes) => <div class="dinkster-path-choice">
          <ProductSelect {...attributes} value={destination()} onChange={setDestination} options={[
            { value: '/studio/client-projects/retained-source-footage/portrait-session/archive/checkpoints', label: 'Portraits', path: '/studio/client-projects/retained-source-footage/portrait-session/archive/checkpoints' },
            { value: 'C:\\Users\\sam\\workspaces\\shared-installations\\dinkster\\models', label: 'Models', path: 'C:\\Users\\sam\\workspaces\\shared-installations\\dinkster\\models' },
            { value: '', label: 'Ask each time' },
          ]} />
          <Show when={destination()}><ProductPath plain value={destination()} /></Show>
        </div>}</ProductField>
        <ProductButton onClick={() => setDialog(true)}>Path in a dialog</ProductButton>
        <Show when={dialog()}><ProductDialog title="Path in a dialog" onDismiss={() => setDialog(false)}>
          <ProductPath value={folder()} />
        </ProductDialog></Show>
      </ProductSection>
      <Show when={tip()}>{(visible) => <ProductTooltip tip={visible()} label="Context help" />}</Show>
    </div>
  )
}
