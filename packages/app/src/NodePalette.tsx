import { createEffect, createMemo, createResource, createSignal, on, Show, type JSX } from 'solid-js'
import { Portal } from 'solid-js/web'
import { blueprintLabels } from './blueprint-search.js'
import Download from 'lucide-solid/icons/download'
import PanelTop from 'lucide-solid/icons/panel-top'
import Wrench from 'lucide-solid/icons/wrench'
import CircleHelp from 'lucide-solid/icons/circle-question-mark'
import {
  defaultTokens, pinSlices, presentedType, typeColor, typeExprCanonicalLabel, typeIdDisplayLabel,
  type LinkDropContext, type LinkDoubleClickContext,
} from '@dinkster/canvas'
import {
  t, activeLocale, autoConnectTarget, cardinalityOf, containsRecord, hasKnownLinkDropAnchorType, hintsMatchLinkDrop, type TypeAcceptance,
  hintsMatchPortFilters, isDeprecated, parseSearchFilters, typeProblemWords,
  createNodeSearch, schemaForEditorRole, schemaInputTypes, schemaMatchesLinkDrop,
  schemaMatchesPortFilters, schemaOutputTypes, semanticDesignTokens, parseAssetTypeId, parseListTypeId, parseStreamTypeId, typeExprFromTypeId, typeIdOwner, typeListOwners,
  type AutoConnectTarget, type GraphDef, type Json, type NodeData, type NodeSchema, type PackBlueprintDescriptor, type SearchAction, type TypeExpr, type TypeDisplayNames, type WidgetRegistry,
} from '@dinkster/core'
import { placeFloatingSurface } from '@dinkster/core/floating-surface'
import {
  BlueprintIcon, SubgraphIcon, ProductButton, ProductMenu, ProductSearch,
  ProductSearchNodePreview, ProductSearchTypeLabel, productSearchTypeName, productSearchTypeOptions,
  type ProductSearchGroup, type ProductSearchRow,
} from '@dinkster/ui'
import { useAppMessage } from './locale.js'
import { useSignal } from './solid-adapter.js'
import { SchemaPreview } from './SchemaPreview.js'
import { searchPlace } from './universal-search.js'
import { palettePreviewSchema } from './palette-node-preview.js'
import { wireDescription } from './wire-description.js'

/** Canvas-pane anchor plus the world position where an immediate pick lands. */
export interface PaletteAnchor {
  readonly x: number
  readonly y: number
  readonly worldX: number
  readonly worldY: number
  readonly destinationGraphId?: string
  readonly linkDrop?: LinkDropContext
  readonly suggestedNode?: { readonly type: string; readonly values: Readonly<Record<string, Json>> }
  readonly splice?: LinkDoubleClickContext
  readonly initialInputTypes?: readonly string[]
  readonly initialOutputTypes?: readonly string[]
}

const placementIcons = { node: PanelTop, subgraph: SubgraphIcon, blueprint: BlueprintIcon, utility: Wrench }

export interface PaletteEntry {
  readonly type: string
  readonly name: string
  readonly category: string
  readonly description?: string
  readonly pack?: string
  readonly kind: 'node' | 'subgraph' | 'blueprint' | 'utility'
  readonly definition?: GraphDef
  readonly placementLabel?: string
  readonly schema?: NodeSchema
  readonly preset?: { readonly target: string; readonly from: string }
  /** Wire capabilities for frontend utilities that have no node schema. */
  readonly acceptsAnyType?: boolean
  readonly givesAnyType?: boolean
  /** Blueprint descriptor and its pack or saved library record. */
  readonly blueprint?:
    | { readonly packId: string; readonly descriptor: PackBlueprintDescriptor }
    | { readonly recordId: string; readonly descriptor: PackBlueprintDescriptor }
  /** Catalog snapshot identity, revalidated by the shared install action. */
  readonly install?: SearchAction
  readonly fields: readonly { readonly text: string; readonly weight: number }[]
}

/** Duplicate names retain canonical context without changing selection identity. */
export function paletteEntryIdentity(
  entry: PaletteEntry,
  duplicateNames: ReadonlyMap<string, string>,
): { readonly visible?: string; readonly accessible: string } {
  const label = duplicateNames.get(entry.type)
  if (label === undefined) return { accessible: entry.name }
  const context = label ? [label] : [...(entry.pack === undefined ? [] : [entry.pack]), entry.category, entry.type]
  return { visible: context.join(' - '), accessible: [entry.name, ...context].join(', ') }
}

export function duplicatePaletteNames(entries: readonly PaletteEntry[]): ReadonlyMap<string, string> {
  const owner = new Map<string, string>()
  const duplicates = new Set<string>()
  for (const entry of entries) {
    const prior = owner.get(entry.name)
    if (prior !== undefined && prior !== entry.type) duplicates.add(entry.name)
    else if (prior === undefined) owner.set(entry.name, entry.type)
  }
  const labels = blueprintLabels(entries)
  return new Map(entries.filter(entry => duplicates.has(entry.name)).map(entry => [entry.type, labels.get(entry.type) ?? '']))
}

export function recentFirst<T>(entries: readonly T[], typeOf: (entry: T) => string, recent: readonly string[], limit: number): T[] {
  return [...entries].sort((a, b) => {
    const ai = recent.indexOf(typeOf(a))
    const bi = recent.indexOf(typeOf(b))
    return (ai < 0 ? recent.length : ai) - (bi < 0 ? recent.length : bi)
  }).slice(0, limit)
}

/** Creation-time eligibility uses the fresh elaborated surface, never a catalog-only entry. */
export function paletteEntryMatchesLinkDrop(entry: PaletteEntry, drop: LinkDropContext): boolean {
  if (entry.install !== undefined) return false
  if (entry.kind === 'utility') return true
  if (entry.schema !== undefined) return schemaMatchesLinkDrop(entry.schema, drop.anchorType, drop.seeking)
  if (entry.blueprint === undefined) return false
  const descriptor = entry.blueprint.descriptor
  return hintsMatchLinkDrop({
    ...(descriptor.boundaryInputs !== undefined ? { inputs: descriptor.boundaryInputs } : {}),
    ...(descriptor.boundaryOutputs !== undefined ? { outputs: descriptor.boundaryOutputs } : {}),
  }, drop.anchorType, drop.seeking)
}

export interface CategoryFolder {
  readonly name: string
  readonly path: string
  readonly count: number
  readonly children: readonly CategoryFolder[]
}

/** Build a slash-delimited folder tree without any UI dependency. */
export function buildCategoryTree(categories: readonly string[]): { folders: CategoryFolder[]; uncategorized: number } {
  interface MutableFolder { name: string; path: string; count: number; children: Map<string, MutableFolder> }
  const roots = new Map<string, MutableFolder>()
  let uncategorized = 0
  for (const raw of categories) {
    const parts = raw.split('/').map((part) => part.trim()).filter(Boolean)
    if (parts.length === 0) { uncategorized++; continue }
    let map = roots
    let path = ''
    for (const name of parts) {
      path = path ? `${path}/${name}` : name
      let folder = map.get(name)
      if (!folder) {
        folder = { name, path, count: 0, children: new Map() }
        map.set(name, folder)
      }
      folder.count++
      map = folder.children
    }
  }
  const freeze = (map: Map<string, MutableFolder>): CategoryFolder[] => [...map.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((folder) => ({ ...folder, children: freeze(folder.children) }))
  return { folders: freeze(roots), uncategorized }
}

export const typeLabelOf = (type: TypeExpr, names?: TypeDisplayNames): string => {
  if (type.kind === 'variable' && !hasKnownLinkDropAnchorType(type)) return 'Any'
  if (type.kind === 'list') return `${typeLabelOf(type.element, names)} list`
  return productSearchTypeName(presentedType({ ...defaultTokens, typeDisplayNames: names }, type).label, (kind, type) => t(`palette.type.${kind}`, { type }))
}

// Keep only the last anchor per direction and schema. A new document can
// supply different entries even while the catalog schemas stay identical.
type WireMatch = { key: string; acceptance: TypeAcceptance | undefined; target: AutoConnectTarget | undefined }
const wireMatches = { in: new WeakMap<NodeSchema, WireMatch>(), out: new WeakMap<NodeSchema, WireMatch>() }

/** The host owns corpus and placement; all browsing state lasts only for this open. */
export function NodePalette(props: {
  anchor: PaletteAnchor
  tokens?: typeof defaultTokens
  entries: () => PaletteEntry[]
  recentTypes: () => readonly string[]
  widgetRegistry: WidgetRegistry
  presetPreview?: (entry: PaletteEntry) => Promise<NodeData | undefined>
  typeDisplayNames?: TypeDisplayNames | undefined
  typeAcceptance?: TypeAcceptance | undefined
  catalogRecovery?: JSX.Element
  replacement?: {
    readonly count: number
    readonly losses: (entry: PaletteEntry) => { readonly wires: readonly {
      readonly label: string
      readonly color?: string
      readonly shape?: 'circle' | 'diamond'
    }[]; readonly rows: readonly string[] }
  } | undefined
  bounds: () => { left: number; top: number; width: number; height: number }
  onCommit: (entry: PaletteEntry) => void
  onHelp?: (entry: PaletteEntry) => void
  onRemoveLinkDrop: () => void
  onClose: () => void
}) {
  const message = useAppMessage()
  const locale = useSignal(activeLocale)
  const tokens = () => props.tokens ?? defaultTokens
  const wirePaint = (type: TypeExpr, direction: 'in' | 'out') => ({
    color: presentedType(tokens(), type).color,
    slices: pinSlices(tokens(), type, direction),
    shape: cardinalityOf(type) === 'list' ? 'diamond' as const : 'circle' as const,
  })
  const searchTypeName = (type: string) => productSearchTypeName(type, (kind, type) => message(`palette.type.${kind}`, { type }))
  const [query, setQuery] = createSignal('')
  const [kind, setKind] = createSignal('all')
  const [category, setCategory] = createSignal<string>()
  const [current, setCurrent] = createSignal<string>()
  const initialRequirements = () => [
    ...(props.anchor.initialInputTypes ?? []).map((type) => ({ direction: 'takes' as const, type })),
    ...(props.anchor.initialOutputTypes ?? []).map((type) => ({ direction: 'gives' as const, type })),
  ]
  const [requirements, setRequirements] = createSignal<readonly { direction: 'takes' | 'gives'; type: string }[]>(initialRequirements())
  const entries = createMemo(() => props.entries())
  const search = createMemo(() => createNodeSearch(entries(), (entry) => [
    ...entry.fields, ...(entry.pack === undefined ? [] : [{ text: entry.pack, weight: 1 }]),
  ], (entry) => entry.name))
  const duplicates = createMemo(() => duplicatePaletteNames(entries()))
  createEffect(on(() => props.anchor, (anchor, previous) => {
    if (previous?.linkDrop !== undefined && anchor.linkDrop === undefined &&
      anchor.worldX === previous.worldX && anchor.worldY === previous.worldY) return
    setQuery('')
    setCategory(undefined)
    setCurrent(undefined)
    setRequirements(initialRequirements())
  }))
  // Compatibility depends on the catalog and wire, not on the typed query.
  // Reuse the chosen target for row labels rather than elaborating it again.
  const linkDropMatches = createMemo(() => {
    const drop = props.anchor.linkDrop
    const found = new Map<PaletteEntry, AutoConnectTarget | true>()
    if (drop === undefined) return found
    const targets = wireMatches[drop.seeking]
    const key = JSON.stringify([locale().tag, drop.anchorType])
    const acceptance = props.typeAcceptance
    for (const entry of entries()) {
      if (entry.install !== undefined) continue
      if (entry.kind === 'utility') { found.set(entry, true); continue }
      if (entry.schema !== undefined) {
        let match = targets.get(entry.schema)
        if (match?.key !== key || match.acceptance !== acceptance) {
          match = { key, acceptance, target: autoConnectTarget(entry.schema, drop.anchorType, drop.seeking) }
          targets.set(entry.schema, match)
        }
        if (match.target !== undefined) found.set(entry, match.target)
      } else if (paletteEntryMatchesLinkDrop(entry, drop)) found.set(entry, true)
    }
    return found
  })
  const matches = createMemo(() => {
    const filters = parseSearchFilters(query())
    const pool = entries().filter((entry) => {
      if (props.replacement !== undefined && (entry.schema === undefined || entry.preset !== undefined || entry.install !== undefined || entry.kind === 'utility' || entry.kind === 'blueprint')) return false
      const drop = props.anchor.linkDrop
      if (drop !== undefined && !linkDropMatches().has(entry)) return false
      const splice = props.anchor.splice
      if (splice !== undefined && (!hasKnownLinkDropAnchorType(splice.fromType) || !hasKnownLinkDropAnchorType(splice.toType) ||
        entry.install !== undefined || (entry.kind !== 'utility' &&
        (entry.schema === undefined || autoConnectTarget(entry.schema, splice.fromType, 'in') === undefined ||
          autoConnectTarget(entry.schema, splice.toType, 'out') === undefined)))) return false
      if (kind() !== 'all' && entry.kind !== kind()) return false
      if (filters.kinds !== undefined && !filters.kinds.has(entry.kind)) return false
      if (category() !== undefined && !(category() === '' ? entry.category.trim() === '' :
        entry.category === category() || entry.category.startsWith(`${category()}/`))) return false
      const selected = {
        inputs: requirements().filter((item) => item.direction === 'takes').map((item) => item.type),
        outputs: requirements().filter((item) => item.direction === 'gives').map((item) => item.type),
      }
      const typed = filters.inputs !== undefined || filters.outputs !== undefined
      const picked = requirements().length > 0
      if (!typed && !picked) return true
      if (entry.schema !== undefined) return (!typed || schemaMatchesPortFilters(entry.schema, filters)) &&
        (!picked || schemaMatchesPortFilters(entry.schema, selected))
      const descriptor = entry.blueprint?.descriptor
      if (descriptor !== undefined) {
        const hints = {
          ...(descriptor.boundaryInputs !== undefined ? { inputs: descriptor.boundaryInputs } : {}),
          ...(descriptor.boundaryOutputs !== undefined ? { outputs: descriptor.boundaryOutputs } : {}),
        }
        return (!typed || hintsMatchPortFilters(hints, filters)) && (!picked || hintsMatchPortFilters(hints, selected))
      }
      return ((filters.inputs?.length ?? 0) + selected.inputs.length === 0 || entry.acceptsAnyType === true) &&
        ((filters.outputs?.length ?? 0) + selected.outputs.length === 0 || entry.givesAnyType === true)
    })
    if (filters.text !== '') {
      const eligible = new Set(pool)
      return search()(filters.text, { limit: 200, filter: (entry) => eligible.has(entry) })
    }
    const sorted = pool.sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type))
    if (props.replacement !== undefined) {
      const lossy = (entry: PaletteEntry) => { const loss = props.replacement!.losses(entry); return loss.wires.length + loss.rows.length > 0 }
      return sorted.sort((a, b) => Number(lossy(a)) - Number(lossy(b)))
    }
    return sorted
  })
  const row = (entry: PaletteEntry): ProductSearchRow => {
    const drop = props.anchor.linkDrop
    const losses = props.replacement?.losses(entry)
    const match = linkDropMatches().get(entry)
    const target = match === true ? undefined : match
    const identity = paletteEntryIdentity(entry, duplicates()).visible ?? (entry.placementLabel ? entry.category : undefined)
    const detail = entry.install !== undefined ? message('search.notInstalled') :
      target !== undefined ? [identity, message(drop!.seeking === 'in' ? 'palette.connection.into' : 'palette.connection.from', { port: target.label })].filter(Boolean).join(' - ') :
        identity ?? searchPlace(entry.category)
    return {
      key: `entry:${entry.type}`, title: entry.name, fuzzyTitle: true, detail,
      ...(entry.placementLabel === undefined ? {} : { detailNote: entry.placementLabel }),
      ...(losses === undefined || losses.wires.length + losses.rows.length === 0 ? {} : {
        status: message(losses.rows.length === 0 ? 'palette.replace.lossCount' : losses.wires.length === 0 ? 'palette.replace.rowLossCount' : 'palette.replace.mixedLossCount',
          { count: losses.wires.length, rows: losses.rows.length }),
      }),
      icon: placementIcons[entry.kind],
      ...(entry.install === undefined ? {} : { detailIcon: Download }),
    }
  }
  const groups = createMemo((): readonly ProductSearchGroup[] => {
    const drop = props.anchor.linkDrop
    const suggestedType = props.anchor.suggestedNode?.type ??
      (drop?.seeking === 'in' && cardinalityOf(drop.anchorType) === 'list'
        ? schemaForEditorRole(entries().flatMap(entry => entry.install === undefined && entry.schema !== undefined
          ? [entry.schema] : []), 'list-unpack')?.type : undefined)
    const suggested = drop !== undefined && parseSearchFilters(query()).text === ''
      ? matches().find(entry => entry.type === suggestedType) : undefined
    if (suggested !== undefined) return [{
      key: 'matches', label: message('palette.kind.nodes'), count: matches().length,
      rows: [suggested, ...recentFirst(matches().filter(entry => entry !== suggested),
        entry => entry.type, props.recentTypes(), matches().length)].map(row),
    }]
    const recent = props.replacement === undefined && parseSearchFilters(query()).text === ''
      ? recentFirst(matches().filter((entry) => props.recentTypes().includes(entry.type)), (entry) => entry.type, props.recentTypes(), 8)
      : []
    const recentTypes = new Set(recent.map((entry) => entry.type))
    const remaining = matches().filter((entry) => !recentTypes.has(entry.type))
    return [
      ...(recent.length === 0 ? [] : [{ key: 'recent', label: message('search.group.recent'), rows: recent.map(row) }]),
      { key: 'matches', label: message('palette.kind.nodes'), count: remaining.length, rows: remaining.map(row) },
    ]
  })
  const selectedKey = () => {
    const keys = groups().flatMap((group) => group.rows.map((item) => item.key))
    return keys.includes(current() ?? '') ? current() : keys[0]
  }
  const selected = () => matches().find((entry) => `entry:${entry.type}` === selectedKey())
  const [presetPreview] = createResource(
    () => props.presetPreview !== undefined && selected()?.preset !== undefined ? selected() : undefined,
    async (entry) => ({ type: entry.type, node: await props.presetPreview!(entry) }),
  )
  const previewNode = (entry: PaletteEntry) => presetPreview()?.type === entry.type ? presetPreview()?.node : undefined
  const announcement = () => {
    const rows = groups().flatMap((group) => group.rows)
    const index = rows.findIndex((item) => item.key === selectedKey())
    if (index < 0 && props.catalogRecovery !== undefined) return ''
    if (index < 0) return query().trim() === ''
      ? message('palette.announcement.noNodes')
      : message('palette.announcement.noMatches', { query: query() })
    return message('palette.announcement.results', { count: rows.length, index: index + 1, name: rows[index]!.title })
  }
  const activate = (key: string) => {
    const entry = matches().find((item) => `entry:${item.type}` === key)
    if (entry !== undefined) props.onCommit(entry)
  }
  const kinds = () => props.replacement !== undefined ? [] : [
    { id: 'all', label: message('search.kind.all') },
    ...(['node', 'blueprint', 'utility', 'subgraph'] as const).filter((id) => id !== 'subgraph' || entries().some((entry) => entry.kind === id))
      .map((id) => ({ id, label: message(`palette.kind.${id === 'node' ? 'nodes' : id === 'blueprint' ? 'blueprints' : id === 'utility' ? 'utilities' : 'subgraphs'}`) })),
  ]
  const typeOptions = (direction: 'in' | 'out'): string[] => {
    const found = new Set<string>()
    const collect = (type: TypeExpr): void => {
      for (const label of typeExprCanonicalLabel(type).split(' | ')) found.add(label)
      if (type.kind === 'list' || type.kind === 'asset' || type.kind === 'stream') collect(type.element)
      else if (type.kind === 'variable') for (const allowed of type.allowedTypes ?? []) collect(allowed)
    }
    for (const entry of entries()) {
      if (entry.schema !== undefined) for (const type of direction === 'in' ? schemaInputTypes(entry.schema) : schemaOutputTypes(entry.schema)) collect(type)
      const descriptor = entry.blueprint?.descriptor
      for (const type of (direction === 'in' ? descriptor?.boundaryInputs : descriptor?.boundaryOutputs) ?? []) found.add(type)
    }
    return productSearchTypeOptions(found, (type) =>
      `${searchTypeName(typeIdDisplayLabel(type, props.typeDisplayNames))}\0${typeIdOwner(type, props.typeDisplayNames) ?? ''}`)
  }
  const typeShape = (type: string) => cardinalityOf(typeExprFromTypeId(type)) === 'list' ? 'diamond' as const : 'circle' as const
  let searchInput!: HTMLInputElement
  const changeQuery = (value: string) => {
    const start = searchInput.selectionStart ?? value.length
    const end = searchInput.selectionEnd ?? start
    const selectionDirection = searchInput.selectionDirection ?? undefined
    let nextStart = start
    let nextEnd = end
    const added: { direction: 'takes' | 'gives'; type: string }[] = []
    const text = value.replace(/(?<!\S)(in|out):(\S+)\s/gi, (token: string, prefix: string, name: string, offset: number) => {
      const side = prefix.toLowerCase() === 'in' ? 'in' : 'out'
      const known = typeOptions(side).filter((type) => {
        const canonical = type.toLowerCase()
        return canonical === name.toLowerCase() || canonical.slice(canonical.lastIndexOf('.') + 1) === name.toLowerCase()
      })
      if (known.length !== 1) return token
      const type = known[0]!
      const direction = side === 'in' ? 'takes' : 'gives'
      const drop = props.anchor.linkDrop
      const wireSelected = drop !== undefined && (drop.seeking === 'in' ? 'takes' : 'gives') === direction &&
        typeExprCanonicalLabel(drop.anchorType) === type
      if (!wireSelected && ![...requirements(), ...added].some((item) => item.direction === direction && item.type === type))
        added.push({ direction, type })
      nextStart -= Math.min(token.length, Math.max(0, start - offset))
      nextEnd -= Math.min(token.length, Math.max(0, end - offset))
      return ''
    })
    if (added.length > 0) setRequirements((items) => [...items, ...added])
    setQuery(text)
    setCurrent(undefined)
    if (text !== value) {
      searchInput.value = text
      searchInput.setSelectionRange(nextStart, nextEnd, selectionDirection)
    }
  }
  const typeMenu = (direction: 'takes' | 'gives') => {
    const wireType = () => {
      const drop = props.anchor.linkDrop
      return drop !== undefined && (drop.seeking === 'in' ? 'takes' : 'gives') === direction
        ? typeExprCanonicalLabel(drop.anchorType) : undefined
    }
    const selected = (type: string) => wireType() === type || requirements().some((item) => item.direction === direction && item.type === type)
    const change = (type: string) => {
      if (wireType() === type) props.onRemoveLinkDrop()
      else setRequirements((items) => selected(type)
        ? items.filter((item) => item.direction !== direction || item.type !== type)
        : [...items, { direction, type }])
      setCurrent(undefined)
      searchInput.focus({ preventScroll: true })
    }
    const label = () => message(direction === 'takes' ? 'palette.filter.takes' : 'palette.filter.gives')
    const options = createMemo(() => typeOptions(direction === 'takes' ? 'in' : 'out'))
    const owners = createMemo(() => typeListOwners(options(), props.typeDisplayNames))
    return <ProductMenu fill="quiet" align="end" bounds={() => panel}
      label={label()} title={label()}
      filter={{ label: message(direction === 'takes' ? 'palette.filter.inputTypes' : 'palette.filter.outputTypes'), placeholder: message('palette.filter.findType') }}
      items={options().map((type) => ({
          label: message(direction === 'takes' ? 'palette.filter.inputType' : 'palette.filter.outputType', { type: searchTypeName(typeIdDisplayLabel(type, props.typeDisplayNames)) }),
          accessibleDescription: type,
          labelContent: <ProductSearchTypeLabel label={searchTypeName(typeIdDisplayLabel(type, props.typeDisplayNames))} direction={direction} color={typeColor(tokens(), type)} shape={typeShape(type)} owner={owners().get(type)} pinAtEnd />,
          checked: selected(type),
          onSelect: () => change(type),
        }))} />
  }
  const categoryOptions = createMemo(() => {
    const tree = buildCategoryTree(entries().map((entry) => entry.category))
    const flatten = (folders: readonly CategoryFolder[]): CategoryFolder[] => folders.flatMap((folder) => [folder, ...flatten(folder.children)])
    return [
      ...flatten(tree.folders).map((folder) => ({ value: folder.path, label: searchPlace(folder.path), count: folder.count })),
      ...(tree.uncategorized === 0 ? [] : [{ value: '', label: message('palette.category.uncategorized'), count: tree.uncategorized }]),
    ]
  })
  const filters = <>{typeMenu('takes')}{typeMenu('gives')}
    <ProductMenu fill="quiet" align="end" bounds={() => panel} label={message('palette.filter.category')}
      filter={{ label: message('palette.filter.categories'), placeholder: message('palette.filter.findCategory') }}
      items={[
        { label: message('palette.category.back'), selected: category() === undefined,
          onSelect: () => { setCategory(undefined); setCurrent(undefined) } },
        ...categoryOptions().map((option) => ({
          label: `${option.label} (${option.count})`, selected: category() === option.value,
          onSelect: () => { setCategory(option.value); setCurrent(undefined); searchInput.focus({ preventScroll: true }) },
        })),
      ]} />
  </>
  const isRecordId = (id: string): boolean => {
    if (props.typeDisplayNames?.records?.has(id)) return true
    const inner = parseListTypeId(id) ?? parseAssetTypeId(id) ?? parseStreamTypeId(id)
    return inner !== undefined && isRecordId(inner)
  }
  let panel!: HTMLDivElement
  const place = () => {
    if (!panel) return
    const bounds = props.bounds()
    panel.style.maxWidth = ''
    const placement = placeFloatingSurface({
      // Reserve a stable opening height so typing cannot move the field.
      surface: { width: panel.offsetWidth, height: Math.min(bounds.height, semanticDesignTokens.space[32] * 12) },
      anchor: { left: props.anchor.x, right: props.anchor.x, top: props.anchor.y, bottom: props.anchor.y },
      bounds: { left: 0, top: 0, right: bounds.width, bottom: bounds.height },
      direction: 'point', align: 'center', margin: semanticDesignTokens.space[4], gap: 0,
    })
    panel.style.left = `${bounds.left + placement.left}px`
    panel.style.top = `${bounds.top + placement.top}px`
    panel.style.maxWidth = `${placement.maxWidth}px`
    panel.style.maxHeight = `${bounds.height - placement.top - semanticDesignTokens.space[4]}px`
  }
  createEffect(() => { props.bounds(); queueMicrotask(place) })
  return <Portal><div class="dinkster-root palette-layer node-palette-layer" data-testid="palette-backdrop">
    <div class="node-palette search-dialog" data-testid="node-palette" role="dialog" aria-modal="true"
      aria-label={message(props.replacement !== undefined ? 'palette.replace.action' : props.anchor.linkDrop === undefined ? 'palette.action.addNode' : 'palette.dialog.addCompatibleNode')}
      data-link-drop={props.anchor.linkDrop?.seeking}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.key !== 'Tab') return
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"]), input:not(:disabled), [tabindex]:not([tabindex="-1"])')]
          .filter((element) => element.getClientRects().length > 0)
        const index = controls.indexOf(document.activeElement as HTMLElement)
        if (event.shiftKey && index <= 0) { event.preventDefault(); controls.at(-1)?.focus() }
        else if (!event.shiftKey && index === controls.length - 1) { event.preventDefault(); controls[0]?.focus() }
      }}
      ref={panel}>
      <ProductSearch label={message(props.replacement !== undefined ? 'palette.replace.action' : 'palette.action.addNode')}
        placeholder={props.replacement === undefined ? message('palette.search.addNodePlaceholder') : props.replacement.count > 1
          ? message('palette.replace.selectionPlaceholder', { count: props.replacement.count }) : message('palette.replace.placeholder')}
        query={query()} onQuery={changeQuery}
        kinds={kinds()} kind={kind()} onKind={(value) => { setKind(value); setCurrent(undefined) }}
        chips={[
          ...(category() === undefined ? [] : [{
            label: category() === '' ? message('palette.category.uncategorized') : searchPlace(category()!),
            name: message('palette.filter.category'),
            removeLabel: message('palette.filter.removeCategory', { category: category() === '' ? message('palette.category.uncategorized') : searchPlace(category()!) }),
            onRemove: () => { setCategory(undefined); setCurrent(undefined) },
          }]),
          ...(props.anchor.linkDrop === undefined ? [] : [{
          label: wireDescription({ fromType: props.anchor.linkDrop.anchorType, ...props.anchor.linkDrop }, props.typeDisplayNames),
          name: message(props.anchor.linkDrop.seeking === 'in' ? 'palette.filter.inputType' : 'palette.filter.outputType', { type: `${wireDescription({ fromType: props.anchor.linkDrop.anchorType, ...props.anchor.linkDrop }, props.typeDisplayNames)}${containsRecord(props.anchor.linkDrop.anchorType) || isRecordId(typeExprCanonicalLabel(props.anchor.linkDrop.anchorType)) ? '' : ` (${typeExprCanonicalLabel(props.anchor.linkDrop.anchorType)})`}` }),
          direction: props.anchor.linkDrop.seeking === 'in' ? 'takes' as const : 'gives' as const,
          ...wirePaint(props.anchor.linkDrop.anchorType, props.anchor.linkDrop.seeking === 'in' ? 'out' : 'in'),
          removeLabel: message('palette.filter.removeConnection'), onRemove: props.onRemoveLinkDrop,
          }]),
          ...requirements().map((item) => {
            const label = item.direction === 'takes' && props.anchor.splice !== undefined &&
              typeExprCanonicalLabel(props.anchor.splice.fromType) === item.type
              ? wireDescription(props.anchor.splice, props.typeDisplayNames)
              : props.anchor.splice !== undefined
                ? typeProblemWords(typeExprFromTypeId(item.type), 'name', props.typeDisplayNames)
                : searchTypeName(typeIdDisplayLabel(item.type, props.typeDisplayNames))
            const name = message(item.direction === 'takes' ? 'palette.filter.inputType' : 'palette.filter.outputType', { type: `${label}${isRecordId(item.type) || label === item.type ? '' : ` (${item.type})`}` })
            const endpoint = item.direction === 'takes' ? props.anchor.splice?.fromType : props.anchor.splice?.toType
            const paint = endpoint !== undefined && typeExprCanonicalLabel(endpoint) === item.type
              ? wirePaint(endpoint, item.direction === 'takes' ? 'out' : 'in')
              : { color: typeColor(tokens(), item.type), shape: typeShape(item.type) }
            return { label, name, direction: item.direction, ...paint,
              removeLabel: message('palette.filter.removeType', { type: name }),
              onRemove: () => { setRequirements((items) => items.filter((candidate) => candidate !== item)); setCurrent(undefined) } }
          }),
        ]}
        filters={filters}
        groups={groups()} {...(selectedKey() === undefined ? {} : { current: selectedKey()! })}
        onCurrent={setCurrent} onActivate={activate} onClose={props.onClose}
        status={announcement()}
        markQuery={parseSearchFilters(query()).text}
        autofocus inputRef={(input) => { searchInput = input; input.dataset.testid = 'palette-search' }}
        notice={props.catalogRecovery}
        empty={{ title: message('palette.empty.title'), detail: message(query().trim() === '' ? 'palette.empty.filters' : 'palette.empty.query') }}
        preview={selected() === undefined ? undefined : <Show when={selected()}>{(entry) => <>
          <ProductSearchNodePreview title={entry().name}
            {...(props.replacement === undefined ? {} : { losses: {
              label: message('palette.replace.loses'), ...props.replacement.losses(entry()),
              moreLabel: (count: number) => message('palette.replace.more', { count }),
              wireCountLabel: (count: number) => message('palette.replace.wireCount', { count }),
            } })}
            {...(entry().description === undefined ? {} : { description: entry().description! })}
            place={[searchPlace(entry().category), entry().pack].filter(Boolean).join(' - ')}
            flags={[
              ...(entry().install === undefined ? [] : [message('search.notInstalled')]),
              ...((entry().blueprint?.descriptor.boundaryInputs?.length ?? 0) === 0 ? [] : [message('palette.ports.declaredInputs')]),
              ...((entry().blueprint?.descriptor.boundaryOutputs?.length ?? 0) === 0 ? [] : [message('palette.ports.declaredOutputs')]),
              ...(entry().schema !== undefined && isDeprecated(entry().schema!) ? [message('palette.status.deprecated')] : []),
              ...(entry().schema?.experimental === true ? [message('palette.status.experimental')] : []),
            ]}
            drawing={<Show when={entry().preset === undefined || previewNode(entry()) !== undefined}><Show when={palettePreviewSchema(entry(), props.typeDisplayNames)}>{(schema) => <SchemaPreview schema={schema()} node={previewNode(entry())} widgets={props.widgetRegistry} typeDisplayNames={props.typeDisplayNames} maximize subgraph={entry().kind === 'subgraph' || entry().kind === 'blueprint'} />}</Show></Show>} />
          <Show when={entry().schema?.hasDocs === true && props.onHelp !== undefined}>
            <ProductButton icon={CircleHelp} onClick={() => props.onHelp?.(entry())}>{message('nodeHelp.action.help')}</ProductButton>
          </Show>
        </>}</Show>}
        previewPlace="floating" />
    </div>
  </div></Portal>
}
