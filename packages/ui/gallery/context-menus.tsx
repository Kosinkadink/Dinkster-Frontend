import { ProductScrollbar } from '../src/scroll.js'
import { For } from 'solid-js'
import type { MenuItem, ResolvedMenuGroup } from '@dinkster/core'
import { ProductCascadingMenu } from '../src/cascading-menu.js'
import { menuFlat } from '../../app/src/menu-target.js'

const action = { kind: 'host', action: 'gallery' } as const
const item = (id: string, label: string, more: Partial<MenuItem> = {}): MenuItem =>
  ({ id, label, action, ...more }) as MenuItem
const submenu = (id: string, label: string, icon?: string): MenuItem =>
  ({ id, label, ...(icon ? { icon } : {}), children: [item(`${id}.child`, 'Child')] }) as MenuItem

interface MenuExample {
  readonly id: string
  readonly caption: string
  readonly groups: readonly ResolvedMenuGroup[]
}

/** Menus shaped like the canvas right-click menus, one for each column layout. */
const examples: readonly MenuExample[] = [
  {
    id: 'typed',
    caption: 'Typed inputs keep their socket colors. Arrow keys enter and leave the submenu.',
    groups: [{ group: 'a', items: [{ id: 'typed', label: 'Choose input', children: [
      item('typed.image', 'Image', { socketType: { kind: 'concrete', name: 'IMAGE' } }),
      item('typed.latent', 'Latent', { socketType: { kind: 'concrete', name: 'LATENT' } }),
    ] }] }],
  },
  {
    id: 'icons',
    caption: 'Every item has an icon: the icons, then the labels, start 12 px in.',
    groups: [
      { group: 'a', items: [submenu('mode', 'Mode', 'sliders-horizontal'), submenu('color', 'Color', 'palette')] },
      { group: 'b', items: [item('copy', 'Copy', { icon: 'copy', shortcut: 'ctrl+c' }), item('delete', 'Delete', { icon: 'trash-2', shortcut: 'delete' })] },
      { group: 'c', items: [item('up-to', 'Run up to selection', { icon: 'circle-play', disabled: true })] },
    ],
  },
  {
    id: 'no-icons',
    caption: 'No item has an icon: the labels start 12 px in, with no empty column.',
    groups: [
      { group: 'a', items: [item('add-node', 'Add node...'), item('add-group', 'Add group'), item('add-value-source', 'Add value source')] },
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
    caption: 'Items that can be checked: a check column comes first, marked on the chosen item.',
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
