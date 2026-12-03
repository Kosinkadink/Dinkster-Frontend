import { Show, createSignal } from 'solid-js'
import {
  BlueprintIcon,
  ProductButton,
  ProductFixesCount,
  ProductFixesNotice,
  ProductToastStack,
  type ProductToastItem,
} from '../src/index.js'
import CircleAlert from 'lucide-solid/icons/circle-alert'
import Library from 'lucide-solid/icons/library'

export function ToastGallery() {
  const [items, setItems] = createSignal<readonly ProductToastItem[]>([])
  const [adjusted, setAdjusted] = createSignal(false)
  const [dismissed, setDismissed] = createSignal(false)
  const [undone, setUndone] = createSignal(false)
  const [activity, setActivity] = createSignal('No action yet')
  let sequence = 0
  const add = (persistent = false) => {
    const id = String(++sequence)
    setItems((previous) => [...previous, persistent
      ? { id, message: 'Run refused', detail: '2 problems', tone: 'error', persistent: true,
          action: { label: 'Show Problems', icon: CircleAlert, onSelect: () => setActivity('Problems opened') } }
      : { id, message: 'Saved', subject: { icon: BlueprintIcon, name: `Color tools ${id}` },
          action: { label: 'Show in Library', icon: Library, onSelect: () => setActivity(`Library opened for Color tools ${id}`) } }])
  }
  return <>
    <div class="dinkster-actions">
      <ProductButton onClick={() => add()}>Show timed toast</ProductButton>
      <ProductButton onClick={() => add(true)}>Show refused toast</ProductButton>
      <ProductButton onClick={() => { setAdjusted(true); setDismissed(false) }}>Show adjusted toast</ProductButton>
    </div>
    <p class="dinkster-metadata" role="status">{activity()}</p>
    <Show when={adjusted() && dismissed()}><ProductFixesCount count={4} label="4 adjusted"
      onOpen={() => setDismissed(false)} /></Show>
    <ProductToastStack notifications={items()} onDismiss={(id) => setItems((previous) => previous.filter((item) => item.id !== id))}
      onDismissAdjusted={() => setDismissed(true)} adjusted={
        <Show when={adjusted() && !dismissed()}>
          <ProductFixesNotice presentation="toast" changes={[
            { id: 'steps', kind: 'limits', target: 'sampler', node: 'Sampler', text: 'steps: 12000 to 10000', count: 4 },
          ]} state={undone() ? 'undone' : 'ready'} strings={{
            adjusted: (count) => `${count} things were adjusted`, adjustedCompact: (count) => `${count} adjusted`, undone: 'Adjustments undone',
            review: 'Review', undo: 'Undo', redo: 'Redo adjustments', dismiss: 'Dismiss adjustments',
            refused: 'One of the adjusted values was changed afterwards.', heading: 'Adjusted in this workflow',
            summary: (changes, nodes) => `${changes} adjustments across ${nodes} nodes`,
            group: (kind, count) => `${kind} (${count})`, settings: 'Open Automatic fixes settings',
          }} onChoose={() => setActivity('Sampler selected')} onUndo={() => setUndone(true)}
            onRedo={() => setUndone(false)} onDismiss={() => setDismissed(true)} onSettings={() => setActivity('Settings opened')} />
        </Show>
      } />
  </>
}
