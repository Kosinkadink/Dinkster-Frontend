import { For, Show, createSignal } from 'solid-js'
import { Download, PanelTop, Wrench } from 'lucide-solid'
import { autoConnectTarget, cardinalityOf, schemaMatchesPortFilters, typeExprFromTypeId, type NodeSchema, type WidgetRegistry } from '@dinkster/core'
import { defaultTokens, typeColor } from '@dinkster/canvas'
import { createWidgetRegistry, registerCoreWidgets, widgetRegistrationDoors } from '@dinkster/widgets'
import { BlueprintIcon, ProductButton, ProductMenu, ProductRecoveryNotice, ProductSearch, ProductSearchNodePreview, ProductSearchTypeLabel, ProductSection, ProductToast, productSearchTypeName, productSearchTypeOptions, type ProductSearchGroup, type ProductToastNotification } from '../src/index.js'
import { NodeDrawing, node } from './search.js'

type Kind = 'node' | 'blueprint' | 'utility'
interface Entry {
  readonly schema: NodeSchema
  readonly kind: Kind
  readonly category: string
  readonly notInstalled?: boolean
}
const entry = (schema: NodeSchema, kind: Kind = 'node', category = 'Image', notInstalled = false): Entry => ({ schema, kind, category, notInstalled })
const stats = node('Image Stats', [['image', 'IMAGE']], [['stats', 'STRING']], 'Measures the size, range and mean colour of one picture or a list of pictures.')
const ENTRIES = [
  entry(node('Image Batch to List', [['batch', 'IMAGE']], [['images', 'list<IMAGE>']], 'Splits a batch of pictures into a list, one picture each.')),
  entry(node('Image List to Batch', [['images', 'list<IMAGE>']], [['batch', 'IMAGE']], 'Joins a list of pictures into one batch.')),
  entry({ ...stats, body: stats.body.map((row) => row.kind === 'input' ? { ...row, acceptsList: true } : row) }),
  entry(node('Image File', [['image', 'asset<IMAGE>']], [['image', 'asset<IMAGE>']], 'Passes an image file without decoding it.')),
  entry(node('Blend Images', [['first', 'IMAGE'], ['second', 'IMAGE']], [['image', 'IMAGE']], 'Mixes two pictures together.')),
  entry(node('Gradient Image', [], [['image', 'IMAGE']], 'Makes a picture that fades from one colour to another.', [['width', 512], ['height', 512]])),
  entry(node('Invert Image', [['image', 'IMAGE']], [['image', 'IMAGE']], 'Flips every colour of the picture.')),
  entry(node('Save Image (PGM)', [['image', 'IMAGE']], [], 'Writes a picture to the library as a grey PGM file.')),
  entry(node('Upscale Image with Model', [['image', 'IMAGE'], ['model', 'UPSCALE_MODEL']], [['image', 'IMAGE']], 'Makes a picture larger with an upscaling model.'), 'node', 'Image', true),
  entry(node('Upscale image 2x', [['image', 'IMAGE']], [['image', 'IMAGE']], 'Doubles a picture in two gentle steps.'), 'blueprint'),
  entry(node('Reroute', [['value', 'IMAGE']], [['value', 'IMAGE']], 'Carries a wire around other nodes.'), 'utility', 'Loops and tools'),
  entry(node('Number to Text', [['number', 'INT']], [['text', 'STRING']], 'Writes a number as text.'), 'node', 'Notes'),
]
const KINDS = [
  { id: 'all', label: 'All' }, { id: 'node', label: 'Nodes' },
  { id: 'blueprint', label: 'Blueprints' }, { id: 'utility', label: 'Utilities' },
]
const RECENT = ['GradientImage', 'ImageStats']
const image = { kind: 'concrete' as const, name: 'IMAGE' }

function NodeSearchExample(props: { id: string; query?: string; wire?: boolean; list?: boolean; recovery?: 'disabled' | 'uninstalled' | 'readonly' | 'failed'; registry: WidgetRegistry }) {
  const [query, setQuery] = createSignal(props.query ?? '')
  const [kind, setKind] = createSignal('all')
  const [wire, setWire] = createSignal(props.wire ?? false)
  const [requirements, setRequirements] = createSignal<readonly { direction: 'takes' | 'gives'; type: string }[]>([])
  const [category, setCategory] = createSignal<string>()
  const [current, setCurrent] = createSignal<string>()
  const [chosen, setChosen] = createSignal('Nothing chosen yet')
  let searchInput!: HTMLInputElement
  const anchor = () => props.list ? { kind: 'list' as const, element: image } : image
  const wireType = () => props.list ? 'list<IMAGE>' : 'IMAGE'
  const wireName = () => props.list ? 'image list' : 'image'
  const target = (item: Entry) => autoConnectTarget(item.schema, anchor(), 'in')
  const [recovered, setRecovered] = createSignal(false)
  const emptyCatalog = () => props.recovery !== undefined && !recovered()
  const corpus = () => ENTRIES.filter((item) =>
    (!emptyCatalog() || item.kind === 'utility') &&
    (!wire() || (!item.notInstalled && target(item) !== undefined)) &&
    (kind() === 'all' || item.kind === kind()) &&
    schemaMatchesPortFilters(item.schema, {
      inputs: requirements().filter((item) => item.direction === 'takes').map((item) => item.type),
      outputs: requirements().filter((item) => item.direction === 'gives').map((item) => item.type),
    }),
  )
  const found = () => corpus().filter((item) =>
    (category() === undefined || item.category === category()) &&
    query().toLowerCase().split(/\s+/u).every((word) => item.schema.displayName.toLowerCase().includes(word)),
  )
  const row = (item: Entry) => ({
    key: item.schema.type,
    title: item.schema.displayName,
    icon: item.kind === 'blueprint' ? BlueprintIcon : item.kind === 'utility' ? Wrench : PanelTop,
    detail: item.notInstalled ? 'Not installed' : wire() ? `into ${target(item)!.port}` : 'dev / image',
    ...(item.notInstalled ? { detailIcon: Download } : {}),
  })
  const groups = (): readonly ProductSearchGroup[] => {
    const recent = query().trim() === '' ? RECENT.flatMap((id) => found().filter((item) => item.schema.type === id)).slice(0, 8) : []
    const remaining = found().filter((item) => !recent.includes(item))
    if (query().trim() === '') remaining.sort((a, b) => a.schema.displayName.localeCompare(b.schema.displayName))
    return [
      { key: 'recent', label: 'Recent', rows: recent.map(row) },
      { key: 'entries', label: 'Nodes', count: remaining.length, rows: remaining.map(row) },
    ]
  }
  const key = () => {
    const keys = groups().flatMap((group) => group.rows.map((item) => item.key))
    return keys.includes(current() ?? '') ? current() : keys[0]
  }
  const selected = () => ENTRIES.find((item) => item.schema.type === key())
  const choose = (id: string) => {
    const item = ENTRIES.find((candidate) => candidate.schema.type === id)
    if (item === undefined) return
    setChosen(item.notInstalled ? `Install ${item.schema.displayName}` : `Place ${item.schema.displayName}${wire() ? ` connected into ${target(item)!.port}` : ''}`)
  }
  const typeMenu = (direction: 'Inputs' | 'Outputs') => {
    const side = direction === 'Inputs' ? 'takes' : 'gives'
    const selected = (type: string) => requirements().some((item) => item.direction === side && item.type === type) || (wire() && side === 'takes' && type === wireType())
    const change = (type: string) => {
      if (wire() && side === 'takes' && type === wireType()) setWire(false)
      else setRequirements((items) => selected(type)
        ? items.filter((item) => item.direction !== side || item.type !== type)
        : [...items, { direction: side, type }])
      setCurrent(undefined)
      searchInput.focus({ preventScroll: true })
    }
    return <ProductMenu
      fill="quiet"
      align="end"
      label={direction}
      title={direction}
      filter={{ label: direction === 'Inputs' ? 'Filter input types' : 'Filter output types', placeholder: 'Find a type' }}
      items={productSearchTypeOptions(['IMAGE', 'list<IMAGE>', 'asset<IMAGE>', 'STRING', 'INT']).map((type) => ({
        label: side === 'takes' ? `Input: ${productSearchTypeName(type.toLowerCase())}` : `Output: ${productSearchTypeName(type.toLowerCase())}`,
        labelContent: <ProductSearchTypeLabel label={productSearchTypeName(type.toLowerCase())} direction={side} color={typeColor(defaultTokens, type)} shape={cardinalityOf(typeExprFromTypeId(type)) === 'list' ? 'diamond' : 'circle'} />,
        checked: selected(type),
        onSelect: () => change(type),
      }))}
    />
  }
  return (
    <div class="dinkster-node-search-example">
      <ProductSearch
        testId={props.id}
        label="Search nodes"
        placeholder="Search nodes"
        inputRef={(input) => { searchInput = input }}
        query={query()}
        onQuery={setQuery}
        kinds={KINDS}
        kind={kind()}
        onKind={setKind}
        chips={[
          ...(category() === undefined ? [] : [{ label: category()!, name: 'Category', removeLabel: `Remove category: ${category()}`, onRemove: () => { setCategory(undefined); setCurrent(undefined) } }]),
          ...(wire() ? [{ label: wireName(), name: `Input: ${wireName()}`, direction: 'takes' as const, color: typeColor(defaultTokens, 'IMAGE'), shape: props.list ? 'diamond' as const : 'circle' as const, removeLabel: 'Remove image constraint', onRemove: () => setWire(false) }] : []),
          ...requirements().map((item) => {
            const label = productSearchTypeName(item.type.toLowerCase())
            const name = item.direction === 'takes' ? `Input: ${label}` : `Output: ${label}`
            return { label, name, direction: item.direction, color: typeColor(defaultTokens, item.type), shape: cardinalityOf(typeExprFromTypeId(item.type)) === 'list' ? 'diamond' as const : 'circle' as const,
              removeLabel: `Remove ${name}`, onRemove: () => setRequirements((items) => items.filter((candidate) => candidate !== item)) }
          }),
        ]}
        filters={<>{typeMenu('Inputs')}{typeMenu('Outputs')}
          <ProductMenu fill="quiet" align="end" label="Category" filter={{ label: 'Filter categories', placeholder: 'Find a category' }}
            items={[
              { label: 'All categories', checked: category() === undefined, onSelect: () => { setCategory(undefined); setCurrent(undefined) } },
              ...[...new Set(ENTRIES.map((item) => item.category))].sort().map((name) => ({
                label: `${name} (${ENTRIES.filter((item) => item.category === name).length})`, checked: category() === name,
                onSelect: () => { setCategory(name); setCurrent(undefined); searchInput.focus({ preventScroll: true }) },
              })),
            ]} />
        </>}
        groups={groups()}
        {...(key() === undefined ? {} : { current: key()! })}
        onCurrent={setCurrent}
        onActivate={choose}
        onClose={() => setChosen('Search closed')}
        notice={emptyCatalog() ? <ProductRecoveryNotice
          message={props.recovery === 'uninstalled' ? 'No node packs are installed' : 'No packs are enabled in this project'}
          {...(props.recovery === 'readonly' ? {} : { action: {
            label: props.recovery === 'uninstalled' ? 'Set up' : 'Enable all installed packs',
            onSelect: () => { if (props.recovery !== 'failed') setRecovered(true) },
          } })}
          {...(props.recovery === 'failed' ? { error: 'Could not enable the packs. The project changed elsewhere.' } : {})} /> : undefined}
        empty={{ title: 'No matches', detail: 'Try another name or type.' }}
        hints={[
          { keys: ['Up', 'Down'], label: 'move' },
          { keys: ['Enter'], label: selected()?.notInstalled ? 'install' : wire() ? 'place and connect' : 'place' },
          { keys: ['Tab'], label: 'filters' },
          { keys: ['Esc'], label: 'close' },
        ]}
        preview={<Show when={selected()}>{(item) => (
          <ProductSearchNodePreview
            title={item().schema.displayName}
            description={item().schema.description ?? ''}
            place="dev / image - dinkster-nodes-dev"
            flags={item().notInstalled ? ['Not installed'] : []}
            drawing={<NodeDrawing schema={item().schema} registry={props.registry} subgraph={item().kind === 'blueprint'} />}
          />
        )}</Show>}
        previewPlace="beside"
      />
      <p class="dinkster-metadata" data-testid={`${props.id}-chosen`}>{chosen()}</p>
    </div>
  )
}

function ReplacementSearchExample(props: { registry: WidgetRegistry }) {
  const candidates = [
    { schema: node('Blend Masked Images', [['image', 'IMAGE'], ['detail', 'IMAGE'], ['mask', 'MASK']], [['image', 'IMAGE']], 'Mixes two pictures through a mask.'), rows: [], losses: [] },
    { schema: node('Mask Image', [['image', 'IMAGE'], ['mask', 'MASK']], [['image', 'IMAGE']], 'Applies a mask to one picture.'), rows: [], losses: [{ label: 'detail from Load Detail', type: 'IMAGE' }] },
    { schema: node('Invert Image', [['image', 'IMAGE']], [['image', 'IMAGE']], 'Flips every colour of the picture.'), rows: [], losses: [{ label: 'detail from Load Detail', type: 'IMAGE' }, { label: 'mask from Load Image', type: 'MASK' }] },
    { schema: node('Blend Image Rows', [['image', 'IMAGE'], ['detail', 'IMAGE'], ['mask', 'MASK']], [['image', 'IMAGE']], 'Mixes pictures without an exposed image group.'), rows: ['images on Blur stack'], losses: [] },
    { schema: node('Mask Image Rows', [['image', 'IMAGE'], ['mask', 'MASK']], [['image', 'IMAGE']], 'Applies a mask without an exposed image group.'), rows: ['images on Blur stack'], losses: [{ label: 'image 1 from Load Image', type: 'IMAGE' }, { label: 'image 1 from Load Image', type: 'IMAGE' }] },
    { schema: node('Latent Passthrough', [['latent', 'LATENT']], [['latent', 'LATENT']], 'Passes a latent without decoding it.'), losses: [
      { label: 'image from Load Image', type: 'IMAGE' }, { label: 'detail from Load Detail', type: 'IMAGE' },
      { label: 'mask from Load Image', type: 'MASK' }, { label: 'image to Save Image', type: 'IMAGE' }, { label: 'image to Preview Image', type: 'IMAGE' },
    ], rows: ['images on Blur stack'] },
  ]
  const lossSummary = (item: typeof candidates[number]) => [
    ...(item.losses.length === 0 ? [] : [`${item.losses.length} ${item.losses.length === 1 ? 'wire' : 'wires'}`]),
    ...(item.rows.length === 0 ? [] : [`${item.rows.length} subgraph ${item.rows.length === 1 ? 'row' : 'rows'}`]),
  ].join(' and ')
  const [query, setQuery] = createSignal('')
  const [requirements, setRequirements] = createSignal([
    { direction: 'takes' as const, type: 'IMAGE' },
    { direction: 'takes' as const, type: 'MASK' },
    { direction: 'gives' as const, type: 'IMAGE' },
  ])
  const [current, setCurrent] = createSignal<string>()
  const [open, setOpen] = createSignal(true)
  const [chosen, setChosen] = createSignal('Original selection is unchanged')
  const [notification, setNotification] = createSignal<ProductToastNotification>()
  let searchInput!: HTMLInputElement
  const typeMenu = (direction: 'takes' | 'gives') => {
    const label = direction === 'takes' ? 'Takes' : 'Gives'
    const selected = (type: string) => requirements().some((item) => item.direction === direction && item.type === type)
    return <ProductMenu fill="quiet" align="end" label={label} title={label}
      filter={{ label: direction === 'takes' ? 'Filter input types' : 'Filter output types', placeholder: 'Find a type' }}
      items={['IMAGE', 'MASK', 'LATENT'].map((type) => ({
        label: `${label} ${type.toLowerCase()}`,
        labelContent: <ProductSearchTypeLabel label={type.toLowerCase()} direction={direction} color={typeColor(defaultTokens, type)} pinAtEnd />,
        checked: selected(type),
        onSelect: () => {
          setRequirements((items) => selected(type)
            ? items.filter((item) => item.direction !== direction || item.type !== type)
            : [...items, { direction, type }])
          setCurrent(undefined)
          searchInput.focus({ preventScroll: true })
        },
      }))} />
  }
  const found = () => candidates.filter((item) =>
    item.schema.displayName.toLowerCase().includes(query().toLowerCase()) && schemaMatchesPortFilters(item.schema, {
      inputs: requirements().filter((item) => item.direction === 'takes').map((item) => item.type),
      outputs: requirements().filter((item) => item.direction === 'gives').map((item) => item.type),
    }),
  )
  const selected = () => found().find((item) => item.schema.type === current()) ?? found()[0]
  const reopen = () => { setOpen(true); setNotification(undefined); setChosen('Original selection is unchanged') }
  const choose = (key: string) => {
    const item = found().find((candidate) => candidate.schema.type === key)
    if (item === undefined) return
    setChosen(`Replaced with ${item.schema.displayName}`)
    setOpen(false)
    setNotification(lossSummary(item) === '' ? undefined : {
      message: `${lossSummary(item)} removed`,
      action: { label: 'Undo', onSelect: () => { setChosen('Original selection restored'); setNotification(undefined) } },
    })
  }
  return <div class="dinkster-node-search-example" data-testid="node-search-replace-example">
    <Show when={open()} fallback={<ProductButton onClick={reopen}>Replace selection</ProductButton>}>
      <ProductSearch testId="node-search-replace" label="Search replacement nodes" placeholder="Replace 2 nodes with..."
        query={query()} onQuery={setQuery}
        inputRef={(input) => { searchInput = input }}
        filters={<>{typeMenu('takes')}{typeMenu('gives')}</>}
        chips={requirements().map((item) => {
          const label = productSearchTypeName(item.type.toLowerCase())
          const name = `${item.direction === 'takes' ? 'Takes' : 'Gives'} ${label}`
          return { label, name, direction: item.direction, color: typeColor(defaultTokens, item.type), removeLabel: `Remove ${name}`,
            onRemove: () => setRequirements((items) => items.filter((candidate) => candidate !== item)) }
        })}
        groups={[{ key: 'replacements', label: 'Nodes', rows: found().map((item) => ({
          key: item.schema.type, title: item.schema.displayName, icon: PanelTop, detail: 'dev / image',
          ...(lossSummary(item) === '' ? {} : { status: `loses ${lossSummary(item)}` }),
        })) }]}
        {...(selected() === undefined ? {} : { current: selected()!.schema.type })}
        onCurrent={setCurrent} onActivate={choose} onClose={() => setOpen(false)}
        empty={{ title: 'No matches', detail: 'Try another name or type.' }}
        hints={[{ keys: ['Up', 'Down'], label: 'move' }, { keys: ['Enter'], label: 'replace' }, { keys: ['Esc'], label: 'close' }]}
        preview={<Show when={selected()}>{(item) => <ProductSearchNodePreview
          title={item().schema.displayName} description={item().schema.description ?? ''} place="dev / image - dinkster-nodes-dev"
          losses={{ label: 'Loses', wires: item().losses.map((wire) => ({ label: wire.label, color: typeColor(defaultTokens, wire.type) })), rows: item().rows, moreLabel: (count) => `and ${count} more`, wireCountLabel: (count) => `${count} wires` }}
          drawing={<NodeDrawing schema={item().schema} registry={props.registry} />} />}</Show>}
        previewPlace="floating" />
    </Show>
    <p class="dinkster-metadata" data-testid="node-search-replace-chosen">{chosen()}</p>
    <ProductToast notification={notification()} onDismiss={() => setNotification(undefined)} />
  </div>
}

export function NodeSearchGallery() {
  const registry = createWidgetRegistry()
  const [chosenLabel, setChosenLabel] = createSignal('Nothing chosen yet')
  registerCoreWidgets(widgetRegistrationDoors(registry))
  return <>
    <ProductSection title="Replace a selection">
      <p class="dinkster-description">Takes and Gives start with the boundary wires. Keeping every wire comes first; a lossy choice replaces immediately and offers Undo.</p>
      <ReplacementSearchExample registry={registry} />
    </ProductSection>
    <For each={[
    { title: 'After typing', text: 'The shared search surface with the node drawn beside the list. Packs are named in the preview, not on every row.', id: 'node-search-typed', query: 'image' },
    { title: 'From a dropped wire', text: 'Only installed entries that can take the wire are offered. The row names the input; Enter places and connects.', id: 'node-search-wire', wire: true },
    { title: 'From a dropped list wire', text: 'A list wire finds list inputs and inputs that take either one value or a whole list. A scalar-only input is not offered.', id: 'node-search-list-wire', wire: true, list: true },
    { title: 'Before you type', text: 'Recently placed nodes, then nodes by name. Category narrows the list without opening another level.', id: 'node-search-before' },
    { title: 'No packs enabled', text: 'Recovery leaves the query in place and brings installed nodes into the same search.', id: 'node-search-disabled', query: 'image', recovery: 'disabled' as const },
    { title: 'Pack-less utilities remain', text: 'The recovery is above utilities that do not need a pack.', id: 'node-search-utilities', query: 'reroute', recovery: 'disabled' as const },
    { title: 'No node packs installed', text: 'Set up opens the existing setup flow.', id: 'node-search-uninstalled', query: 'image', recovery: 'uninstalled' as const },
    { title: 'Read-only project', text: 'The explanation remains without an action the caller cannot take.', id: 'node-search-readonly', query: 'image', recovery: 'readonly' as const },
    { title: 'Recovery failure', text: 'The engine reason stays below the action.', id: 'node-search-failed', query: 'image', recovery: 'failed' as const },
  ]}>{(example) => <ProductSection title={example.title}>
    <p class="dinkster-description">{example.text}</p>
    <NodeSearchExample {...example} registry={registry} />
  </ProductSection>}</For>
    <ProductSection title="Custom menu labels">
      <p class="dinkster-description">The type word and dot are visible; the full label names each control. Descriptions remain separate from that name.</p>
      <ProductMenu label="Type label examples" triggerName="Choose example type" title="Choose an example type"
        labelContent={<ProductSearchTypeLabel label="image" direction="takes" color={typeColor(defaultTokens, 'IMAGE')} />}
        items={[
          { label: 'Image input', labelContent: <ProductSearchTypeLabel label="image" direction="takes" color={typeColor(defaultTokens, 'IMAGE')} />, onSelect: () => setChosenLabel('Image input') },
          { label: 'Image output', labelContent: <ProductSearchTypeLabel label="image" direction="gives" color={typeColor(defaultTokens, 'IMAGE')} />, description: 'Accepts a picture from the node.', onSelect: () => setChosenLabel('Image output') },
          ...['image', 'mask', 'model', 'latent'].map((type) => ({
            label: `Unavailable ${type} type`,
            description: 'This type cannot be selected in this example. Enabled choices remain reachable above these disabled rows.',
            disabled: true,
            onSelect: () => {},
          })),
        ]} />
      <p class="dinkster-metadata" data-testid="custom-menu-chosen">{chosenLabel()}</p>
    </ProductSection>
  </>
}
