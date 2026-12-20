import { ProductScrollbar } from '../src/scroll.js'
import { For } from 'solid-js'
import { coreMenuContributions, loadDocument, type MenuItem, type ResolvedMenuGroup } from '@dinkster/core'
import { ProductCascadingMenu } from '../src/cascading-menu.js'
import { menuFlat } from '../../app/src/menu-target.js'
import seed from '../../core/fixtures/workflows/seed-basic.json'

const action = { kind: 'host', action: 'gallery' } as const
const item = (id: string, label: string, more: Partial<MenuItem> = {}): MenuItem =>
  ({ id, label, action, ...more }) as MenuItem
const submenu = (id: string, label: string, icon?: string): MenuItem =>
  ({ id, label, ...(icon ? { icon } : {}), children: [item(`${id}.child`, 'Child')] }) as MenuItem

const nodeColor = coreMenuContributions().find((menu) => menu.id === 'core.node.color')!.resolve({
  doc: loadDocument(seed).document!, graphId: 'g0', target: { kind: 'node', nodeId: 'n0' },
  selection: { nodes: ['n0'], links: [], reroutes: [] }, worldX: 0, worldY: 0,
})[0]!

interface MenuExample {
  readonly id: string
  readonly caption: string
  readonly groups: readonly ResolvedMenuGroup[]
}

/** Menus shaped like the canvas right-click menus, one for each column layout. */
const examples: readonly MenuExample[] = [
  {
    id: 'icons',
    caption: 'Every item has an icon: the icons, then the labels, start 12 px in.',
    groups: [
      { group: 'a', items: [submenu('mode', 'Mode', 'sliders-horizontal'), nodeColor] },
      { group: 'b', items: [item('copy', 'Copy', { icon: 'copy', shortcut: 'ctrl+c' }), item('delete', 'Delete', { icon: 'trash-2', shortcut: 'delete' })] },
      { group: 'c', items: [item('up-to', 'Run up to selection', { icon: 'circle-play', disabled: true })] },
    ],
  },
  {
    id: 'no-icons',
    caption: 'No item has an icon: the labels start 12 px in, with no empty column.',
    groups: [
      { group: 'a', items: [item('add-node', 'Add node...'), item('add-group', 'Add group'), {
        id: 'typed', label: 'Choose input', children: [
          item('typed.image', 'Image', { socketType: { kind: 'concrete', name: 'IMAGE' } }),
          item('typed.latent', 'Latent', { socketType: { kind: 'concrete', name: 'LATENT' } }),
        ],
      }] },
      { group: 'b', items: [item('paste', 'Paste', { shortcut: 'ctrl+v' }), item('empty-subgraph', 'Create empty subgraph')] },
    ],
  },
  {
    id: 'mixed',
    caption: 'A node menu: Group, Minimize and Rename have icons; Reset name has none, and its label starts in the same column.',
    groups: [
      { group: 'a', items: [item('up-to', 'Run up to selection', { icon: 'circle-play', disabled: true })] },
      { group: 'b', items: [submenu('mode', 'Mode', 'sliders-horizontal')] },
      {
        group: 'c',
        items: [
          item('group', 'Group', { icon: 'square-dashed' }),
          item('minimize', 'Minimize', { icon: 'minimize-2', shortcut: 'alt+c' }),
          item('rename', 'Rename...', { icon: 'pencil' }),
          item('reset-name', 'Reset name'),
          submenu('color', 'Color', 'palette'),
        ],
      },
      { group: 'd', items: [item('copy', 'Copy', { icon: 'copy' }), item('delete', 'Delete', { icon: 'trash-2', shortcut: 'delete' })] },
    ],
  },
  {
    id: 'checkable',
    caption: 'Items that can be checked: the cyan check at the right marks the chosen item.',
    groups: [
      {
        group: 'a',
        items: [
          item('inherit', 'Inherit', { checked: true }),
          item('off', 'Off', { checked: false }),
          item('cheap', 'Cheap', { checked: false }),
          item('quality', 'Quality', { checked: false }),
          item('auto', 'Auto', { checked: false }),
        ],
      },
    ],
  },
]

/** The shared menu used by the app, in each column layout. */
export function ContextMenuGallery() {
  return (
    <div class="dinkster-canvas-examples">
      <For each={examples}>
        {(example) => (
          <><figure class="dinkster-canvas-example" data-testid={`context-menu-example-${example.id}`}>
            <div class="dinkster-canvas-example-stage dinkster-context-menu-stage">
              <ProductCascadingMenu
                anchor={{ x: 12, y: 12 }} entries={menuFlat(example.groups)}
                onInvoke={() => {}}
                onClose={() => {}}
              />
            </div>
            <figcaption class="dinkster-metadata">{example.caption}</figcaption>
          </figure><ProductScrollbar /></>
        )}
      </For>
    </div>
  )
}
