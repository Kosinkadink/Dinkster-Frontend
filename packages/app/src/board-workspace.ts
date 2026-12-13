import {
  BOARD_MAX_NAME, BOARD_MEDIA_TYPE, DocumentStore, assetMultiSelect, boardMediaKindOf, buildGraphConnectivity, connectSharedBoardSession, coreCommandRegistry, createLocalBoardSession, createSignal, initialValuesOf, documentResolver, effectiveWidgetDefault, elabInputsOf, elaborateInterface, emptyBoard, exposedKey, exposedToJson, isAssetWidgetInput, isValidCollabTitle, jsonSameValue, loadBoard, loadDocument, planBoardCommand, t, valueKeyOf,
  type AssetRef, type BoardAsset, type BoardCardItem, type BoardCardSource, type BoardDocument, type BoardItemInput, type BoardRect, type BoardSession, type BoardTake, type CollabSessionDescriptor, type ControllerMode, type Json, type NodeSchema, type SharedBoardSession, type WorkflowDocument,
} from '@dinkster/core'
import type { AssetUploadDestination, DinksterConnection, LibraryRecord } from '@dinkster/client'
import { invalidatePageReads } from '@dinkster/ui'
import type { CollabTransport } from './collab.js'
import { PresenceChannel } from './collab-presence.js'
import { assetUploadPolicy, isCompatible } from './asset-browser/helpers.js'
import { importAssetFile, type AssetFileImportProgress } from './asset-browser/import-file.js'
import { buildParamRows, parameterValueCommand, parameterValueEditable, type ParamRow } from './app-view-rows.js'
import { assetGuessCandidateToRef } from './dialog-requests.js'
import { widgetInputValueCommand } from './widget-editor-command.js'
import { DUPLICATE_BOARD_NAME, lowestFreeName, savedDocumentNames } from './document-names.js'
import type { SharedWorkerTabConnection } from './workspace-worker-connection.js'
import { MAX_SCALE, MIN_SCALE, type Viewport } from '@dinkster/canvas'

type BoardConnection = Pick<DinksterConnection, 'uploadMediaAsset' | 'checkAssetAvailability' |
  'uploadAsset' | 'createLibraryRecord' | 'patchLibraryRecord' | 'getLibraryRecord' | 'fetchAssetText' |
  'listLibrary' | 'listLocalAssets' | 'guessAssets' | 'fetchMountSettings' | 'uploadNamedAsset' | 'uploadLatentAsset'> &
  Partial<Pick<DinksterConnection, 'fetchBlueprintBody'>>

export interface BoardMediaFile {
  readonly file: File
  readonly width?: number
  readonly height?: number
  readonly duration?: number
}

export function boardMediaRects(assets: readonly Pick<BoardAsset, 'mediaType' | 'width' | 'height'>[], point: { readonly x: number; readonly y: number }): readonly BoardRect[] {
  let x = point.x
  let y = point.y
  let rowHeight = 0
  return assets.map((asset, index) => {
    const ratio = asset.width && asset.height ? asset.width / asset.height : 280 / 175
    const sound = boardMediaKindOf(asset.mediaType) === 'sound'
    const height = sound ? 80 : Math.max(16, 280 / ratio)
    const width = sound ? 320 : height * ratio
    if (index > 0 && index % 4 === 0) {
      x = point.x
      y += rowHeight + 24
      rowHeight = 0
    }
    const rect = { x, y, width, height }
    x += width + 24
    rowHeight = Math.max(rowHeight, height)
    return rect
  })
}

export interface BoardEntry {
  readonly id: string
  readonly title: string
  readonly name: string | undefined
  readonly baseUrl: string
  readonly session: BoardSession
  readonly shared?: {
    readonly descriptor: CollabSessionDescriptor
    readonly session: SharedBoardSession
    readonly presence: PresenceChannel
  }
}

export interface BoardRecovery {
  readonly title: string
  readonly baseUrl: string
  readonly document: BoardDocument
  readonly viewport?: Viewport
  readonly interruptedImports?: readonly string[]
  readonly saved?: { readonly record: LibraryRecord; readonly snapshot: BoardDocument }
}

/** Compatibility follows the exposed face, not node names or hidden inputs. */
export function cardInputAcceptsMedia(row: ParamRow, asset: BoardAsset): boolean {
  if (row.kind !== 'live' || !parameterValueEditable(row) || row.derived || row.spec === undefined || !isAssetWidgetInput(row.item.spec) || row.spec.selection === true || row.spec.place === true) return false
  const accept = row.spec.options['accept']
  return isCompatible({ ...asset, id: asset.digest, source: { id: 'board', label: 'Board' } },
    Array.isArray(accept) ? accept.filter((value): value is string => typeof value === 'string') : [], row.spec.kind)
}

function cardMediaInput(document: WorkflowDocument, asset: BoardAsset,
  resolve: (type: string) => NodeSchema | undefined,
) {
  return buildParamRows(document, documentResolver(document, resolve)).find((row) => cardInputAcceptsMedia(row, asset))
}

function cardFace(document: WorkflowDocument, kind: BoardCardItem['kind'], name: string,
  resolve: (type: string) => NodeSchema | undefined,
): WorkflowDocument {
  if (kind !== 'blueprint') return document
  let root = 'board-root'
  while (document.graphs[root]) root += '-copy'
  const schema = documentResolver(document, resolve)(`#${document.root}`)
  if (!schema) throw new Error('Blueprint inputs are unavailable')
  const values = initialValuesOf(schema) as Record<string, Json>
  const wrapped = loadDocument({
    ...document, root,
    graphs: { ...document.graphs, [root]: {
      id: root, name, nodes: { n0: { id: 'n0', type: `#${document.root}`, values } },
      links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
    } },
    view: { graphs: { ...document.view.graphs, [root]: { nodes: { n0: { position: { x: 0, y: 0 } } } } } },
    ext: { ...document.ext, 'dinkster.exposed': exposedToJson(elabInputsOf(elaborateInterface(schema,
      { values },
    )).map((input) => ({ graphId: root, nodeId: 'n0', inputId: input.spec.id }))) },
  })
  if (!wrapped.document) throw new Error(wrapped.diagnostics.map((diagnostic) => diagnostic.message).join('; '))
  return wrapped.document
}

/** Only the exposed editor's declared, writable node inputs belong to its card. */
export function cardEditorWrites(row: Extract<ParamRow, { kind: 'live' }>, document: WorkflowDocument,
  resolve: (type: string) => NodeSchema | undefined,
) {
  const writes = new Map<string, typeof row.entry>()
  if (!parameterValueEditable(row) || row.derived) return writes
  if (!row.editor) writes.set(row.valueKey, row.entry)
  const graph = document.graphs[row.entry.graphId]!
  const connectivity = buildGraphConnectivity(graph)(row.node.id)
  const schema = documentResolver(document, resolve)(row.node.type)
  if (!schema) return writes
  const inputs = elabInputsOf(elaborateInterface(schema, row.node, connectivity))
  for (const valueKey of Object.values(row.item.parts?.writes ?? {})) {
    const input = inputs.find((candidate) => valueKeyOf(candidate) === valueKey)
    if (!input || input.derivedValue !== undefined || input.readOnly || input.disabled || input.inert ||
      input.kept !== undefined || connectivity.isInputConnected(input.address.port as string)) continue
    if (!writes.has(valueKey)) writes.set(valueKey, { ...row.entry, inputId: input.spec.id })
  }
  return writes
}

/** Capture the same resolved face the card displays, including editor companion inputs. */
export function boardTakeValues(document: WorkflowDocument, resolve: (type: string) => NodeSchema | undefined) {
  const values: Record<string, Json> = {}
  const names: Record<string, string> = {}
  for (const row of buildParamRows(document, documentResolver(document, resolve))) {
    if (row.kind !== 'live') continue
    if (!row.editor && row.value !== undefined) {
      const key = exposedKey(row.entry)
      values[key] = row.value
      names[key] = row.label
    }
    const writes = cardEditorWrites(row, document, resolve)
    if (!writes.size) continue
    const schema = documentResolver(document, resolve)(row.node.type)
    const graph = document.graphs[row.entry.graphId]!
    const inputs = schema ? elabInputsOf(elaborateInterface(schema, row.node, buildGraphConnectivity(graph)(row.node.id))) : []
    for (const [valueKey, entry] of writes) {
      const input = inputs.find((input) => valueKeyOf(input) === valueKey)
      const stored = row.node.values[valueKey]
      const value = stored !== undefined ? stored : input?.automatic?.value ??
        (input?.spec.widget ? effectiveWidgetDefault(input.spec.widget) : undefined)
      if (value === undefined) continue
      const key = exposedKey(entry)
      values[key] = value
      names[key] ??= entry.inputId === row.entry.inputId ? row.label : entry.inputId
    }
  }
  return { values, names }
}

/** Apply exposed overrides and private advancing controls without changing source bytes. */
export function applyCardInputs(document: WorkflowDocument, values: Readonly<Record<string, Json>>,
  resolve: (type: string) => NodeSchema | undefined,
  controllers: Readonly<Record<string, ControllerMode>> = {},
): WorkflowDocument {
  const store = new DocumentStore(document, coreCommandRegistry([], documentResolver(document, resolve)))
  const pending = new Set(Object.keys(values))
  while (pending.size > 0) {
    const allRows = buildParamRows(store.doc, documentResolver(store.doc, resolve))
    const rows = allRows.filter((candidate) => pending.has(exposedKey(candidate.entry)))
    // Choose the branch before applying values belonging to that branch.
    const selectors = rows.filter((candidate) => candidate.kind === 'live' && candidate.item.origin.kind === 'selector')
      .sort((a, b) => a.entry.inputId.length - b.entry.inputId.length)
    const row = selectors[0] ?? rows[0]
    if (!row) {
      const companion = allRows.filter((candidate): candidate is Extract<ParamRow, { kind: 'live' }> => candidate.kind === 'live')
        .flatMap((candidate) => [...cardEditorWrites(candidate, store.doc, resolve).values()])
        .find((input) => pending.has(exposedKey(input)))
      if (companion) {
        const key = exposedKey(companion)
        pending.delete(key)
        const graph = store.doc.graphs[companion.graphId]!
        const node = graph.nodes[companion.nodeId]!
        const schema = documentResolver(store.doc, resolve)(node.type)!
        const input = elabInputsOf(elaborateInterface(schema, node, buildGraphConnectivity(graph)(node.id)))
          .find((candidate) => candidate.spec.id === companion.inputId)!
        const result = store.dispatch(widgetInputValueCommand(companion.graphId, {
          kind: 'input', nodeId: companion.nodeId, valueKey: valueKeyOf(input),
          ...(input.materialize === undefined ? {} : { materialize: input.materialize }),
        }, values[key]!))
        if (!result.ok) throw new Error(result.diagnostics.map((diagnostic) => diagnostic.message).join('; '))
        continue
      }
      const controller = cardControllerInputs(store.doc, resolve)
        .find((input) => !input.fixed && (pending.has(input.key) || pending.has(exposedKey(input))))
      if (!controller) break
      const key = pending.has(controller.key) ? controller.key : exposedKey(controller)
      pending.delete(key)
      const result = store.dispatch({ command: 'node.setValue', params: {
        graphId: controller.graphId, nodeId: controller.nodeId, inputId: controller.inputId, value: values[key]!,
      } })
      if (!result.ok) throw new Error(result.diagnostics.map((diagnostic) => diagnostic.message).join('; '))
      continue
    }
    const key = exposedKey(row.entry)
    pending.delete(key)
    if (row.kind === 'stale') throw new Error(`Card input is unavailable: ${row.reason}`)
    if (!parameterValueEditable(row)) continue
    const result = store.dispatch(parameterValueCommand(row, values[key]!))
    if (!result.ok) throw new Error(result.diagnostics.map((diagnostic) => diagnostic.message).join('; '))
  }
  for (const row of buildParamRows(store.doc, documentResolver(store.doc, resolve))) {
    if (row.kind !== 'live' || row.linked || row.derived || row.spec?.controller !== 'after_generate') continue
    const mode = controllers[exposedKey(row.entry)]
    if (mode === undefined) continue
    const result = store.dispatch({ command: 'node.setController', params: {
      graphId: row.entry.graphId, nodeId: row.entry.nodeId, inputId: row.valueKey, mode,
    } })
    if (!result.ok) throw new Error(result.diagnostics.map((diagnostic) => diagnostic.message).join('; '))
  }
  return store.doc
}

function cardControllerInputs(document: WorkflowDocument, resolve: (type: string) => NodeSchema | undefined) {
  const resolver = documentResolver(document, resolve)
  return Object.values(document.graphs).flatMap((graph) => {
    const connectivity = buildGraphConnectivity(graph)
    return Object.values(graph.nodes).flatMap((node) => {
      const schema = resolver(node.type)
      if (!schema) return []
      return elabInputsOf(elaborateInterface(schema, node, connectivity(node.id))).flatMap((input) => {
        const widget = input.spec.widget
        if (widget?.controller !== 'after_generate' || input.derivedValue !== undefined ||
          connectivity(node.id).isInputConnected(input.address.port as string)) return []
        const inputId = valueKeyOf(input)
        return [{ graphId: graph.id, nodeId: node.id, inputId,
          key: exposedKey({ graphId: graph.id, nodeId: node.id, inputId: input.spec.id }),
          fixed: (node.controllers?.[inputId] ?? widget.controllerInitial ?? 'randomize') === 'fixed' }]
      })
    })
  })
}

/** Board documents share the existing transport, without pretending to be workflows. */
export class BoardWorkspace {
  readonly entries = createSignal<readonly BoardEntry[]>([])
  readonly changed = createSignal(0)
  readonly libraryChanged = createSignal(0)
  readonly scope: string
  private readonly pending = new Set<string>()
  private readonly adopting = new Map<() => void, string>()
  private readonly cancellations = new Map<string, number>()
  private readonly importing = new Map<AbortController, string>()
  private readonly importNames = new Map<AbortController, readonly string[]>()
  private readonly saved = new Map<string, { connection: BoardConnection; record: LibraryRecord; snapshot: BoardDocument }>()
  private readonly saving = new Map<BoardEntry, Promise<void>>()
  private readonly opening = new Map<string, object>()
  private readonly titles = new Map<string, string>()
  private readonly viewports = new Map<string, Viewport>()
  private nameAuthority: SharedWorkerTabConnection | undefined
  private registeredNames = new Map<string, string>()
  private epoch = 0
  private disposed = false

  constructor(private readonly options: {
    readonly transport: CollabTransport
    readonly project: string
    readonly actorId: string
    readonly backend: () => string | undefined
    readonly mediaConnection: (baseUrl: string) => BoardConnection | undefined
    readonly uploadLimits: (baseUrl: string) => Readonly<Record<string, number>> | null | undefined
    readonly onConflict: (id: string, message: string) => void
  }) {
    this.scope = `shared:board:${options.project}`
    const subscriptions = new Map<BoardEntry, () => void>()
    this.entries.subscribe((entries) => {
      for (const [entry, unsubscribe] of subscriptions) {
        if (!entries.includes(entry)) { unsubscribe(); subscriptions.delete(entry) }
      }
      for (const entry of entries) {
        if (subscriptions.has(entry)) continue
        const stops = [entry.session.document.subscribe(() => this.changed.update((value) => value + 1))]
        if (entry.shared) {
          const session = entry.shared.session
          const update = () => {
            const title = session.title.get()
            if (title !== undefined) this.titles.set(JSON.stringify([entry.baseUrl, entry.id]), title)
            this.entries.update((entries) => [...entries])
          }
          stops.push(session.title.subscribe(update), session.canEdit.subscribe(update))
          const presence = entry.shared.presence
          stops.push(() => presence.dispose(), session.status.subscribe((status) => {
            if (status === 'closed' || status === 'error') presence.dispose()
            const connection = this.options.mediaConnection(entry.baseUrl)
            if (status === 'closed' && connection) invalidatePageReads(connection)
          }))
        }
        subscriptions.set(entry, () => { for (const stop of stops) stop() })
      }
      this.changed.update((value) => value + 1)
      void this.syncNames().catch((error: unknown) => {
        this.options.onConflict(entries[0]?.id ?? '', error instanceof Error ? error.message : String(error))
      })
    })
  }

  async connectNameAuthority(connection: SharedWorkerTabConnection | undefined): Promise<void> {
    this.nameAuthority = connection
    this.registeredNames.clear()
    await this.syncNames()
  }

  private syncNames(): Promise<string | undefined> {
    const current = new Map(this.entries.get().map((entry) => [entry.id, entry.title]))
    const entries = [...current].filter(([id, title]) => this.registeredNames.get(id) !== title)
      .map(([id, title]) => ({ id, title }))
    const removals = [...this.registeredNames.keys()].filter((id) => !current.has(id))
    this.registeredNames = current
    return this.nameAuthority?.boardNames({ entries, removals }) ?? Promise.resolve(undefined)
  }

  isDirty(id: string): boolean {
    const entry = this.entries.get().find((candidate) => candidate.id === id)
    const saved = this.saved.get(id)
    if (!entry) return false
    if (!saved) return Object.keys(entry.session.doc.items).length > 0
    return saved.connection !== this.options.mediaConnection(entry.baseUrl) ||
      saved.record.name !== entry.title ||
      !jsonSameValue(entry.session.doc as unknown as Json, saved.snapshot as unknown as Json)
  }

  viewport(id: string): Viewport | undefined {
    return this.viewports.get(id)
  }

  setViewport(id: string, viewport: Viewport): void {
    if (!this.entries.get().some((entry) => entry.id === id)) return
    this.viewports.set(id, viewport)
    this.changed.update((value) => value + 1)
  }

  recovery(): readonly BoardRecovery[] {
    return this.entries.get().map((entry) => {
      const saved = this.saved.get(entry.id)
      const viewport = this.viewports.get(entry.id)
      const interruptedImports = [...this.importing].flatMap(([controller, id]) =>
        id === entry.id ? this.importNames.get(controller) ?? [] : [])
      return { title: entry.title, baseUrl: entry.baseUrl, document: entry.session.doc,
        ...(viewport === undefined ? {} : { viewport }),
        ...(interruptedImports.length === 0 ? {} : { interruptedImports }),
        ...(saved === undefined ? {} : { saved: { record: saved.record, snapshot: saved.snapshot } }) }
    })
  }

  restoreRecovery(value: unknown): BoardEntry | undefined {
    if (value === null || typeof value !== 'object') return undefined
    const recovery = value as Partial<BoardRecovery>
    if (typeof recovery.title !== 'string' || typeof recovery.baseUrl !== 'string') return undefined
    const document = loadBoard(recovery.document).document
    if (!document) return undefined
    const entry = this.open(document, recovery.title, recovery.baseUrl)
    const viewport = recovery.viewport
    if (viewport && Number.isFinite(viewport.x) && Number.isFinite(viewport.y) &&
      Number.isFinite(viewport.scale) && viewport.scale >= MIN_SCALE && viewport.scale <= MAX_SCALE)
      this.setViewport(entry.id, { x: viewport.x, y: viewport.y, scale: viewport.scale })
    const record = recovery.saved?.record
    const snapshot = loadBoard(recovery.saved?.snapshot).document
    const connection = this.options.mediaConnection(entry.baseUrl)
    if (connection && snapshot?.lineage === entry.id && record && typeof record.id === 'string' &&
      typeof record.name === 'string' && typeof record.digest === 'string' && record.scope === 'local' &&
      record.mediaType === BOARD_MEDIA_TYPE && Number.isSafeInteger(record.revision) && record.revision >= 0) {
      this.saved.set(entry.id, { connection, record, snapshot })
      this.changed.update((value) => value + 1)
    }
    return entry
  }

  /** Serialize saves for the exact open entry, never a same-identity replacement. */
  async save(id: string): Promise<void> {
    const entry = this.mediaEntry(id)
    const previous = this.saving.get(entry) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(() => this.saveEntry(entry))
    this.saving.set(entry, next)
    try { await next } finally { if (this.saving.get(entry) === next) this.saving.delete(entry) }
  }

  private async saveEntry(entry: BoardEntry): Promise<void> {
    const connection = this.options.mediaConnection(entry.baseUrl)
    if (!connection) throw new Error('This Board\'s backend is unavailable')
    const current = () => !this.disposed && this.entries.get().includes(entry) && this.options.mediaConnection(entry.baseUrl) === connection
    if (!current()) throw new Error('Board changed before saving')
    const snapshot = entry.session.doc
    const title = entry.title
    const link = this.saved.get(entry.id)
    if (link?.record.name !== title) await this.assertNameAvailable(entry, title)
    const digest = await connection.uploadAsset(JSON.stringify(snapshot))
    if (!current()) throw new Error('Board changed while saving')
    let record: LibraryRecord
    if (link?.connection === connection) {
      const patched = await connection.patchLibraryRecord(link.record.id, { scope: 'local', revision: link.record.revision, digest, name: title })
      if (!patched.ok) throw new Error('Saved Board changed elsewhere; close and reopen it before saving again')
      record = patched.record
    } else {
      record = await connection.createLibraryRecord({ scope: 'local', name: title, digest, mediaType: BOARD_MEDIA_TYPE, labels: ['board'] })
    }
    if (!current()) throw new Error('Board was saved, but its original document is no longer active')
    this.saved.set(entry.id, { connection, record, snapshot })
    this.changed.update((value) => value + 1)
    this.libraryChanged.update((value) => value + 1)
  }

  /** Resolve saved bytes on their owning project connection before opening a Board. */
  async openSaved(recordId: string, baseUrl: string, stillWanted: () => boolean = () => true): Promise<BoardEntry> {
    const connection = this.options.mediaConnection(baseUrl)
    if (this.disposed || !connection) throw new Error('This Board\'s backend is unavailable')
    const key = JSON.stringify([baseUrl, recordId])
    const token = {}
    this.opening.set(key, token)
    const epoch = this.epoch
    const current = () => !this.disposed && stillWanted() && this.opening.get(key) === token && this.options.mediaConnection(baseUrl) === connection
    try {
      const record = await connection.getLibraryRecord(recordId, 'local')
      if (!current()) throw new Error('Board backend changed while opening')
      if (!record || record.mediaType !== BOARD_MEDIA_TYPE) throw new Error('Saved Board is unavailable')
      const text = await connection.fetchAssetText(record.digest)
      if (!current()) throw new Error('Board backend changed while opening')
      if (text === undefined) throw new Error('Saved Board bytes are unavailable')
      const loaded = loadBoard(JSON.parse(text) as unknown)
      if (!loaded.document) throw new Error(loaded.diagnostics.map((diagnostic) => diagnostic.message).join('; '))
      if ((this.cancellations.get(loaded.document.lineage) ?? 0) > epoch) throw new Error('Board was closed while opening')
      const existing = this.entries.get().find((entry) => entry.id === loaded.document!.lineage)
      if (existing) {
        if (existing.baseUrl !== baseUrl) throw new Error('This Board is already open on another backend')
        const link = this.saved.get(existing.id)
        if (link?.connection !== connection || link.record.id !== record.id)
          throw new Error('Another Board with this document identity is already open; close it before opening this record')
        if (link.record.revision !== record.revision || link.record.digest !== record.digest)
          throw new Error('Saved Board changed since it was opened; close and reopen it to load the saved version')
        return existing
      }
      const entry = this.open(loaded.document, record.name, baseUrl)
      this.saved.set(entry.id, { connection, record, snapshot: entry.session.doc })
      this.changed.update((value) => value + 1)
      return entry
    } finally { if (this.opening.get(key) === token) this.opening.delete(key) }
  }

  async create(baseUrl: string): Promise<BoardEntry> {
    const connection = this.options.mediaConnection(baseUrl)
    if (!connection) throw new Error('This Board\'s backend is unavailable')
    const records = await savedDocumentNames(connection, BOARD_MEDIA_TYPE)
    if (this.options.mediaConnection(baseUrl) !== connection) throw new Error('Board backend changed')
    const document = emptyBoard()
    const unavailable = [...records.map((record) => record.name), ...this.entries.get().map((entry) => entry.title)]
    const authority = this.nameAuthority
    const title = authority ? await authority.boardNames({ entries: [], removals: [],
      claim: { id: document.lineage, title: 'Untitled board', allocate: true, unavailable } })
      : lowestFreeName('Untitled board', unavailable)
    try {
      if (this.options.mediaConnection(baseUrl) !== connection || this.nameAuthority !== authority) throw new Error('Board backend changed')
      return this.open(document, title, baseUrl)
    } catch (error) {
      await authority?.boardNames({ entries: [], removals: [document.lineage] })
      throw error
    }
  }

  private async assertNameAvailable(entry: BoardEntry, title: string): Promise<void> {
    const connection = this.options.mediaConnection(entry.baseUrl)
    if (!connection) throw new Error('This Board\'s backend is unavailable')
    const records = await savedDocumentNames(connection, BOARD_MEDIA_TYPE)
    const link = this.saved.get(entry.id)
    if (records.some((record) => record.name === title &&
      !(link?.connection === connection && link.record.id === record.id)) ||
      this.entries.get().some((other) => other !== entry && other.title === title))
      throw new Error(DUPLICATE_BOARD_NAME)
    if (!this.entries.get().includes(entry)) throw new Error('Board changed while checking its name')
    const authority = this.nameAuthority
    await authority?.boardNames({ entries: [], removals: [],
      claim: { id: entry.id, title, unavailable: records.filter((record) =>
        !(link?.connection === connection && link.record.id === record.id)).map((record) => record.name) } })
    if (!this.entries.get().includes(entry)) {
      await authority?.boardNames({ entries: [], removals: [entry.id] })
      throw new Error('Board changed while checking its name')
    }
  }

  open(document: BoardDocument, title: string | undefined, baseUrl: string): BoardEntry {
    if (this.disposed) throw new Error('Board workspace is closed')
    const existing = this.entries.get().find((entry) => entry.id === document.lineage)
    if (existing) return existing
    const key = JSON.stringify([baseUrl, document.lineage])
    if (title !== undefined) this.titles.set(key, title)
    const titles = this.titles
    const entry: BoardEntry = {
      id: document.lineage, baseUrl, session: createLocalBoardSession(document),
      get name() { return titles.get(key) },
      get title() { return this.name ?? t('board.title') },
    }
    this.entries.update((entries) => [...entries, entry])
    return entry
  }

  displayTitle(id: string, baseUrl: string): string {
    return this.titles.get(JSON.stringify([baseUrl, id])) ?? t('board.title')
  }

  canRename(id: string): boolean {
    const entry = this.entries.get().find((candidate) => candidate.id === id)
    return entry !== undefined && (!entry.shared ||
      (this.options.transport.rename !== undefined && entry.shared.session.canEdit.get()))
  }

  async rename(id: string, title: string): Promise<void> {
    const entry = this.mediaEntry(id)
    if (!this.canRename(id)) throw new Error('This Board cannot be renamed')
    if (!isValidCollabTitle(title)) throw new Error('Board names must be non-blank and at most 200 characters')
    if (title === entry.title) return
    try {
      await this.assertNameAvailable(entry, title)
      if (!this.entries.get().includes(entry)) throw new Error('Board changed while renaming')
      if (this.entries.get().some((other) => other !== entry && other.title === title))
        throw new Error(DUPLICATE_BOARD_NAME)
      if (entry.shared) {
        await this.options.transport.rename!(entry.baseUrl, entry.shared.descriptor.sessionId, title)
      } else {
        this.titles.set(JSON.stringify([entry.baseUrl, id]), title)
        this.entries.update((entries) => [...entries])
      }
    } catch (error) {
      const current = this.entries.get().find((candidate) => candidate.id === id)
      await this.nameAuthority?.boardNames({ entries: current ? [{ id, title: current.title }] : [], removals: current ? [] : [id] })
      throw error
    }
  }

  /** Board media omits executable descriptor fields; recover them from this backend, never guesses. */
  async resolveMediaAsset(id: string, itemId: string, stillWanted: () => boolean = () => true): Promise<AssetRef | undefined> {
    const entry = this.mediaEntry(id)
    const item = entry.session.doc.items[itemId]
    if (!item || !('asset' in item)) throw new Error('The selected result is no longer on this Board')
    const connection = this.options.mediaConnection(entry.baseUrl)
    if (!connection) throw new Error('This Board\'s backend is unavailable')
    const current = () => !this.disposed && stillWanted() && this.entries.get().includes(entry) &&
      entry.session.doc.items[itemId] === item && this.options.mediaConnection(entry.baseUrl) === connection
    const assertCurrent = () => { if (!current()) throw new Error('Board changed while resolving the selected result') }
    assertCurrent()
    const availability = await connection.checkAssetAvailability([item.asset.digest], { scope: 'local' })
    assertCurrent()
    if (!availability.some((row) => row.digest === item.asset.digest && row.status === 'available')) return undefined
    let cursor: string | undefined
    do {
      const page = await connection.listLocalAssets({ scope: 'local', limit: 200,
        ...(cursor === undefined ? {} : { cursor }) })
      assertCurrent()
      const found = page.assets.find((row) => row.asset.digest === item.asset.digest)?.asset
      if (found) return boardMediaKindOf(found.mediaType) === item.kind ? { ...found } : undefined
      cursor = page.cursor
    } while (cursor !== undefined)
    const matches = await connection.guessAssets([item.asset.name], { [item.asset.name]: item.asset.digest })
    assertCurrent()
    for (const candidate of matches.flatMap((match) => match.candidates)) {
      if (!candidate.held || candidate.digest !== item.asset.digest) continue
      const ref = assetGuessCandidateToRef(candidate)
      if (ref && boardMediaKindOf(ref.mediaType) === item.kind) return { ...ref }
    }
    return undefined
  }

  /** Test the same source face that placement uses, without creating a card or running it. */
  async cardAcceptsMedia(id: string, kind: BoardCardItem['kind'], source: BoardCardSource,
    asset: BoardAsset, resolve: (type: string) => NodeSchema | undefined,
    stillWanted: () => boolean = () => true,
  ): Promise<boolean> {
    const entry = this.mediaEntry(id)
    const connection = this.options.mediaConnection(entry.baseUrl)
    if (!connection) throw new Error('This Board\'s backend is unavailable')
    const current = () => !this.disposed && stillWanted() && this.entries.get().includes(entry) &&
      this.options.mediaConnection(entry.baseUrl) === connection
    const loaded = await this.cardSource(connection, kind, source, current)
    if (!current()) throw new Error('Board changed while loading the card')
    return cardMediaInput(cardFace(loaded.document, kind, loaded.name ?? '', resolve), asset, resolve) !== undefined
  }

  /** Resolve and validate the source before committing a single undoable placement. */
  async placeCard(id: string, source: {
    readonly project: string
    readonly baseUrl: string
    readonly kind: BoardCardItem['kind']
    readonly source: BoardCardSource
    readonly name: string
  }, point: { readonly x: number; readonly y: number }, stillWanted: () => boolean = () => true,
    continuation?: {
      readonly itemId: string
      readonly asset: AssetRef
      readonly resolve: (type: string) => NodeSchema | undefined
    },
  ): Promise<string> {
    const entry = this.mediaEntry(id)
    if (source.project !== this.options.project || source.baseUrl !== entry.baseUrl)
      throw new Error('Cards must come from this Board\'s project and backend')
    const selection = structuredClone(source)
    const location = { ...point }
    const connection = this.options.mediaConnection(entry.baseUrl)
    if (!connection) throw new Error('This Board\'s backend is unavailable')
    const origin = continuation === undefined ? undefined : entry.session.doc.items[continuation.itemId]
    const asset = continuation === undefined ? undefined : structuredClone(continuation.asset)
    if (continuation && (!origin || !('asset' in origin) || origin.asset.digest !== asset?.digest))
      throw new Error('The selected result is no longer on this Board')
    const current = () => !this.disposed && stillWanted() && this.entries.get().includes(entry) &&
      this.options.mediaConnection(entry.baseUrl) === connection &&
      (origin === undefined || entry.session.doc.items[origin.id] === origin)
    const loaded = await this.cardSource(connection, selection.kind, selection.source, current)
    if (!current()) throw new Error('Board changed while loading the card; nothing was placed')
    let x = location.x - 170
    let y = location.y - 94
    let values: Record<string, Json> = {}
    let continuedFrom: BoardCardItem['continuedFrom']
    if (continuation && origin && 'asset' in origin && asset) {
      const document = cardFace(loaded.document, selection.kind, loaded.name ?? selection.name, continuation.resolve)
      const input = cardMediaInput(document, asset, continuation.resolve)
      if (!input || input.kind !== 'live') throw new Error('This source has no compatible exposed input')
      const availability = await connection.checkAssetAvailability([asset.digest], { scope: 'local' })
      if (!current()) throw new Error('Board changed while loading the card; nothing was placed')
      if (!availability.some((row) => row.digest === asset.digest && row.status === 'available'))
        throw new Error('The selected result file is unavailable')
      const inputKey = exposedKey(input.entry)
      values = { [inputKey]: assetMultiSelect(input.item.spec.type) ? [asset] : asset }
      continuedFrom = [{ itemId: origin.id, inputKey }]
      x = origin.rect.x + origin.rect.width + 24
      y = origin.rect.y
      for (;;) {
        const hits = Object.values(entry.session.doc.items).filter((item) => item.kind !== 'section' &&
          x < item.rect.x + item.rect.width + 24 && x + 340 + 24 > item.rect.x &&
          y < item.rect.y + item.rect.height + 24 && y + 188 + 24 > item.rect.y)
        if (!hits.length) break
        x = Math.max(...hits.map((item) => item.rect.x + item.rect.width + 24))
      }
    } else {
      while (Object.values(entry.session.doc.items).some((item) => item.rect.x === x && item.rect.y === y)) {
        x += 24
        y += 24
      }
    }
    const result = entry.session.dispatch({ command: 'board.item.add', params: { items: [{
      kind: selection.kind, name: (loaded.name ?? selection.name).slice(0, BOARD_MAX_NAME),
      source: selection.source, values, autoSize: true, rect: { x, y, width: 340, height: 188 },
      ...(continuedFrom === undefined ? {} : { continuedFrom }),
    }] } })
    if (!result.ok) throw new Error(result.diagnostics.map((diagnostic) => diagnostic.message).join('; '))
    return result.created[0]!
  }

  async wireResult(id: string, itemId: string, cardId: string, inputKey: string,
    resolve: (type: string) => NodeSchema | undefined,
    stillWanted: () => boolean = () => true,
  ): Promise<void> {
    const entry = this.mediaEntry(id)
    const origin = entry.session.doc.items[itemId]
    const card = entry.session.doc.items[cardId]
    if (!origin || !('asset' in origin) || !card || (card.kind !== 'workflow' && card.kind !== 'blueprint'))
      throw new Error('The result or card is no longer on this Board')
    const connection = this.options.mediaConnection(entry.baseUrl)
    const current = () => !this.disposed && stillWanted() && this.entries.get().includes(entry) &&
      entry.session.doc.items[itemId] === origin && entry.session.doc.items[cardId] === card &&
      this.options.mediaConnection(entry.baseUrl) === connection
    const asset = await this.resolveMediaAsset(id, itemId, current)
    if (!asset || !current()) return
    const document = await this.loadCard(id, cardId, resolve, current)
    if (!current()) return
    const row = buildParamRows(document, documentResolver(document, resolve)).find((row) => exposedKey(row.entry) === inputKey)
    if (!row || row.kind !== 'live' || !cardInputAcceptsMedia(row, asset))
      throw new Error('This field cannot take the selected result')
    const result = entry.session.dispatch({ command: 'board.card.input', params: {
      id: cardId, input: row.entry, value: assetMultiSelect(row.item.spec.type) ? [asset] : asset, resultItemId: itemId,
    } })
    if (!result.ok) throw new Error(result.diagnostics.map((diagnostic) => diagnostic.message).join('; '))
  }

  /** A private compile/control snapshot; neither source bytes nor editing tabs are changed. */
  async loadCard(id: string, cardId: string, resolve: (type: string) => NodeSchema | undefined,
    stillWanted: () => boolean = () => true,
  ): Promise<WorkflowDocument> {
    const entry = this.mediaEntry(id)
    const card = entry.session.doc.items[cardId]
    if (!card || (card.kind !== 'workflow' && card.kind !== 'blueprint')) throw new Error('Card is no longer on this Board')
    const connection = this.options.mediaConnection(entry.baseUrl)
    const document = await this.loadCardSource(id, cardId, resolve, () => stillWanted() && entry.session.doc.items[cardId] === card)
    if (this.disposed || !stillWanted() || !this.entries.get().includes(entry) || entry.session.doc.items[cardId] !== card ||
      this.options.mediaConnection(entry.baseUrl) !== connection) throw new Error('Card changed while loading')
    return this.resolveCardInputs(id, cardId, document, resolve)
  }

  /** Discard hidden controls made fixed in the source before they can be exposed again. */
  resolveCardInputs(id: string, cardId: string, document: WorkflowDocument,
    resolve: (type: string) => NodeSchema | undefined,
  ): WorkflowDocument {
    const entry = this.mediaEntry(id)
    const card = entry.session.doc.items[cardId]
    if (!card || (card.kind !== 'workflow' && card.kind !== 'blueprint')) throw new Error('Card is no longer on this Board')
    const snapshot = applyCardInputs(document, card.values, resolve, card.controllers)
    const exposed = new Set(buildParamRows(snapshot, documentResolver(snapshot, resolve))
      .flatMap((row) => [exposedKey(row.entry), ...(row.kind === 'live' ? [exposedKey({ ...row.entry, inputId: row.valueKey })] : [])]))
    const fixed = new Set(cardControllerInputs(snapshot, resolve)
      .filter((input) => input.fixed && !exposed.has(exposedKey(input)) && !exposed.has(input.key))
      .flatMap((input) => [exposedKey(input), input.key]))
    const values = Object.fromEntries(Object.entries(card.values).filter(([key]) => !fixed.has(key)))
    if (!jsonSameValue(card.values, values)) entry.session.dispatch({ command: 'board.card.inputs', params: { id: cardId, values } })
    for (const key of Object.keys(card.controllers ?? {})) {
      if (!exposed.has(key)) entry.session.dispatch({ command: 'board.card.controller', params: { id: cardId, key } })
    }
    return snapshot
  }

  /** Read the original document without card overrides or an executable Blueprint wrapper. */
  async loadCardDocument(id: string, cardId: string,
    stillWanted: () => boolean = () => true,
  ): Promise<WorkflowDocument> {
    const entry = this.mediaEntry(id)
    const card = entry.session.doc.items[cardId]
    if (!card || (card.kind !== 'workflow' && card.kind !== 'blueprint')) throw new Error('Card is no longer on this Board')
    const connection = this.options.mediaConnection(entry.baseUrl)
    if (!connection) throw new Error('This Board\'s backend is unavailable')
    const current = () => {
      const latest = entry.session.doc.items[cardId]
      return !this.disposed && stillWanted() && this.entries.get().includes(entry) &&
        this.options.mediaConnection(entry.baseUrl) === connection && latest?.kind === card.kind &&
        jsonSameValue(latest.source, card.source)
    }
    const loaded = await this.cardSource(connection, card.kind, card.source, current)
    if (!current()) throw new Error('Card changed while loading')
    return loaded.document
  }

  /** The source defaults stay separate from overrides so undo can restore them without another fetch. */
  async loadCardSource(id: string, cardId: string, resolve: (type: string) => NodeSchema | undefined,
    stillWanted: () => boolean = () => true,
  ): Promise<WorkflowDocument> {
    const entry = this.mediaEntry(id)
    const card = entry.session.doc.items[cardId]
    if (!card || (card.kind !== 'workflow' && card.kind !== 'blueprint')) throw new Error('Card is no longer on this Board')
    const document = await this.loadCardDocument(id, cardId, stillWanted)
    return cardFace(document, card.kind, card.name, resolve)
  }

  private async cardSource(connection: BoardConnection, kind: BoardCardItem['kind'], source: BoardCardSource,
    current: () => boolean,
  ): Promise<{ readonly document: WorkflowDocument; readonly name?: string }> {
    let document: WorkflowDocument | undefined
    let name: string | undefined
    if (source.kind === 'library') {
      const record = await connection.getLibraryRecord(source.recordId, 'local')
      if (!current()) throw new Error('Board changed while loading the card')
      if (!record || record.mediaType !== 'application/x-dinkster-workflow+json' || !record.labels.includes(kind))
        throw new Error(`The saved ${kind} is no longer available`)
      name = record.name
      const text = await connection.fetchAssetText(record.digest)
      if (!current()) throw new Error('Board changed while loading the card')
      if (text !== undefined) document = loadDocument(JSON.parse(text) as unknown).document
    } else {
      if (kind !== 'blueprint') throw new Error('Only blueprints can come from a pack')
      document = await connection.fetchBlueprintBody?.(source.packId, source.blueprintId, source.digest)
      if (!current()) throw new Error('Board changed while loading the card')
    }
    if (!document) throw new Error(`The ${kind} source bytes are unavailable or invalid`)
    if (kind === 'blueprint' && !document.graphs[document.root]?.boundary)
      throw new Error('The blueprint source is not a boundary subgraph')
    return { document, ...(name === undefined ? {} : { name }) }
  }

  /** Refuse mismatched source context and missing bytes before placing recorded Assets. */
  async placeMedia(id: string, source: {
    readonly project: string
    readonly baseUrl: string
    readonly assets: readonly BoardAsset[]
    readonly run?: Omit<BoardTake, 'items'> & { readonly job: string; readonly places?: readonly BoardRect[] }
  }, point: { readonly x: number; readonly y: number }): Promise<readonly string[]> {
    const entry = this.mediaEntry(id)
    if (source.project !== this.options.project || source.baseUrl !== entry.baseUrl)
      throw new Error('Media must come from this Board\'s project and backend')
    const run = source.run === undefined ? undefined : structuredClone(source.run)
    if (run && Object.hasOwn(entry.session.doc.runs ?? {}, run.job)) return []
    const assets = structuredClone(source.assets)
    const items = run && assets.length === 0 ? [] : this.mediaItems(entry, assets, point)
    const connection = this.options.mediaConnection(entry.baseUrl)
    if (!connection) throw new Error('This Board\'s backend is unavailable')
    const abort = new AbortController()
    this.importing.set(abort, id)
    try {
      const availability = assets.length === 0 ? [] : await connection.checkAssetAvailability([...new Set(assets.map((asset) => asset.digest))], {
        scope: 'local', signal: abort.signal,
      })
      this.assertMediaCurrent(entry, abort.signal, connection)
      if (assets.some((asset) => !availability.some((row) => row.digest === asset.digest && row.status === 'available')))
        throw new Error('Some media is unavailable; nothing was placed')
      return this.commitMedia(entry, run?.places?.length
        ? this.fitRunMedia(entry, items, run.places) : items, run)
    } finally { this.importing.delete(abort) }
  }

  /** Fix a run's held places before submission; saved and removed results still inform its count. */
  reserveResultPlaces(id: string, cardId: string, savingNodes: number,
    occupied: readonly BoardRect[] = [], previousJob?: string,
  ): readonly BoardRect[] {
    const entry = this.mediaEntry(id)
    const board = entry.session.doc
    const card = board.items[cardId]
    if (!card || (card.kind !== 'workflow' && card.kind !== 'blueprint'))
      throw new Error('This card is unavailable')
    const previous = previousJob === undefined
      ? Object.values(board.runs ?? {}).reverse().find((run) => run.card === cardId)
      : board.runs?.[previousJob]
    const count = Math.min(8, Math.max(1, previous?.items.length ?? savingNodes))
    const places: BoardRect[] = []
    const left = card.rect.x + card.rect.width + 24
    let top = card.rect.y
    for (let index = 0; index < count; index += 1) {
      const prior = board.items[previous?.items[index] ?? '']
      const size = prior && 'asset' in prior ? prior.rect : { width: 280, height: 175 }
      if (index > 0 && index % 2 === 0) {
        const row = places.slice(-2)
        top = Math.max(...row.map((place) => place.y + place.height)) + 24
      }
      const before = places.at(-1)
      places.push({ x: index % 2 === 0 ? left : before!.x + before!.width + 24,
        y: top, width: size.width, height: size.height })
    }
    const box = { x: left, y: card.rect.y,
      width: Math.max(...places.map((place) => place.x + place.width)) - left,
      height: Math.max(...places.map((place) => place.y + place.height)) - card.rect.y }
    const obstacles = [...Object.values(board.items).filter((item) => item.kind !== 'section').map((item) => item.rect), ...occupied]
    const y = this.freeResultRow(box, obstacles)
    return places.map((place) => ({ ...place, y: place.y + y - box.y }))
  }

  private freeResultRow(box: BoardRect, obstacles: readonly BoardRect[]): number {
    let y = box.y
    for (;;) {
      const hits = obstacles.filter((item) => box.x < item.x + item.width + 24 &&
        box.x + box.width + 24 > item.x && y < item.y + item.height + 24 && y + box.height + 24 > item.y)
      if (!hits.length) return y
      y = Math.max(...hits.map((item) => item.y + item.height + 24))
    }
  }

  private fitRunMedia(entry: BoardEntry, items: readonly BoardItemInput[], held: readonly BoardRect[]): readonly BoardItemInput[] {
    const obstacles = Object.values(entry.session.doc.items).filter((item) => item.kind !== 'section').map((item) => item.rect)
    const last = held.at(-1)!
    const left = held[0]!.x
    let offset = 0
    let column = 0
    let sizes = [held[0]!, held[1] ?? last]
    let rowTop = held[0]!.y
    const nextRow = () => {
      const below = rowTop + Math.max(...sizes.map((size) => size.height)) + 24
      offset += 2
      sizes = [held[offset] ?? last, held[offset + 1] ?? last]
      rowTop = Math.max(below, held[offset]?.y ?? below)
      if (offset >= held.length) rowTop = this.freeResultRow({ x: left, y: rowTop,
        width: sizes[0]!.width + sizes[1]!.width + 24,
        height: Math.max(...sizes.map((size) => size.height)) }, obstacles)
      column = 0
    }
    return items.map((item) => {
      if (column === 2) nextRow()
      let place = { x: left + (column === 0 ? 0 : sizes[0]!.width + 24),
        y: rowTop, width: sizes[column]!.width, height: sizes[column]!.height }
      if (this.freeResultRow(place, obstacles) !== rowTop) {
        nextRow()
        rowTop = this.freeResultRow({ x: left, y: rowTop,
          width: sizes[0]!.width + sizes[1]!.width + 24,
          height: Math.max(...sizes.map((size) => size.height)) }, obstacles)
        place = { x: left, y: rowTop, width: sizes[0]!.width, height: sizes[0]!.height }
      }
      column += 1
      const scale = Math.min(1, place.width / item.rect.width, place.height / item.rect.height)
      return { ...item, rect: { x: place.x, y: place.y, width: item.rect.width * scale, height: item.rect.height * scale } }
    })
  }

  /** Upload the whole batch before placing it as one undoable Board edit. */
  async importMedia(id: string, files: readonly BoardMediaFile[], point: { readonly x: number; readonly y: number },
    destination: AssetUploadDestination = {}, signal?: AbortSignal,
    onProgress?: (index: number, progress: AssetFileImportProgress) => void,
  ): Promise<readonly string[]> {
    signal?.throwIfAborted()
    const entry = this.mediaEntry(id)
    const batch = files.map(({ file, width, height, duration }) => {
      const kind = boardMediaKindOf(file.type)
      if (!kind) throw new Error(`Unsupported Board media: ${file.name}`)
      return { file, kind, metadata: {
        ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}),
        ...(duration !== undefined ? { duration } : {}),
      } }
    })
    if (batch.length === 0) throw new Error('No media to import')
    const connection = this.options.mediaConnection(entry.baseUrl)
    if (!connection) throw new Error('This Board\'s backend is unavailable')
    const target = { ...destination }
    const location = { ...point }
    const abort = new AbortController()
    const currentSignal = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal
    this.importing.set(abort, id)
    this.importNames.set(abort, batch.map(({ file }) => file.name))
    this.changed.update((value) => value + 1)
    const assets: BoardAsset[] = []
    try {
      for (const [index, { file, kind, metadata }] of batch.entries()) {
        this.assertMediaCurrent(entry, currentSignal, connection)
        const mediaKind = kind === 'picture' ? 'media/image' : kind === 'video' ? 'media/video' : 'media/audio'
        const result = await importAssetFile(file, {
          baseUrl: entry.baseUrl, connection, destination: target, signal: currentSignal,
          kind: mediaKind, accept: [kind === 'picture' ? 'image/*' : kind === 'video' ? 'video/*' : 'audio/*'],
          policy: assetUploadPolicy(mediaKind, this.options.uploadLimits(entry.baseUrl)),
          ...(onProgress === undefined ? {} : { onProgress: (progress: AssetFileImportProgress) => onProgress(index, progress) }),
          current: () => !currentSignal.aborted && !this.disposed && this.entries.get().includes(entry) &&
            this.options.mediaConnection(entry.baseUrl) === connection,
        })
        this.assertMediaCurrent(entry, currentSignal, connection)
        if (!result) throw new Error('Board changed while importing; nothing was placed')
        const asset = result.asset
        if (boardMediaKindOf(asset.mediaType) !== kind) throw new Error('Uploaded media has an unexpected kind')
        assets.push({ ...metadata, digest: asset.digest, mediaType: asset.mediaType, name: asset.name.slice(0, BOARD_MAX_NAME) })
      }
      return this.commitMedia(entry, this.mediaItems(entry, assets, location))
    } finally {
      this.importing.delete(abort)
      this.importNames.delete(abort)
      this.changed.update((value) => value + 1)
    }
  }

  private mediaEntry(id: string): BoardEntry {
    const entry = this.entries.get().find((candidate) => candidate.id === id)
    if (this.disposed || !entry) throw new Error('Board is not open')
    return entry
  }

  private assertMediaCurrent(entry: BoardEntry, signal: AbortSignal, connection: BoardConnection): void {
    signal.throwIfAborted()
    if (this.disposed || !this.entries.get().includes(entry) ||
        this.options.mediaConnection(entry.baseUrl) !== connection)
      throw new Error('Board changed while importing; nothing was placed')
  }

  private cancelImports(id: string): void {
    for (const [abort, owner] of this.importing) if (owner === id) abort.abort()
  }

  private mediaItems(entry: BoardEntry, assets: readonly BoardAsset[], point: { readonly x: number; readonly y: number }): readonly BoardItemInput[] {
    const rects = boardMediaRects(assets, point)
    const items = assets.map((asset, index): BoardItemInput => {
      const kind = boardMediaKindOf(asset.mediaType)
      if (!kind) throw new Error(`Unsupported Board media: ${asset.name}`)
      return { kind, asset, rect: rects[index]! }
    })
    const plan = planBoardCommand(entry.session.doc, { command: 'board.item.add', params: { items } })
    if (!plan.ok) throw new Error(plan.diagnostics.map((diagnostic) => diagnostic.message).join('; '))
    return items
  }

  private commitMedia(entry: BoardEntry, items: readonly BoardItemInput[], run?: Omit<BoardTake, 'items'> & { readonly job: string }): readonly string[] {
    const result = entry.session.dispatch(run === undefined
      ? { command: 'board.item.add', params: { items } }
      : { command: 'board.run.add', params: { ...run, items } })
    if (!result.ok) throw new Error(result.diagnostics.map((diagnostic) => diagnostic.message).join('; '))
    return result.created
  }

  async discover(): Promise<readonly CollabSessionDescriptor[]> {
    const baseUrl = this.options.backend()
    if (this.disposed || baseUrl === undefined) return []
    return (await this.options.transport.list(baseUrl, this.scope))
      .filter((descriptor) => descriptor.scope === this.scope && descriptor.documentKind === 'board')
  }

  savedRecordId(id: string): string | undefined {
    return this.saved.get(id)?.record.id
  }

  async share(id: string): Promise<BoardEntry> {
    if (this.disposed) throw new Error('Board workspace is closed')
    const entry = this.entries.get().find((entry) => entry.id === id)
    if (!entry) throw new Error('Board is not open')
    if (entry.shared) return entry
    if (this.pending.has(id)) throw new Error('Board publication is already in progress')
    this.pending.add(id)
    const connection = this.options.mediaConnection(entry.baseUrl)
    if (connection) invalidatePageReads(connection)
    const revision = entry.session.revision
    const snapshot = entry.session.doc
    const name = entry.name
    try {
      const descriptor = await this.options.transport.create(entry.baseUrl, {
        scope: this.scope, documentKind: 'board', documentId: entry.id, snapshot,
        ...(name !== undefined ? { title: name } : {}),
      })
      try {
        return await this.adopt(descriptor, entry.baseUrl, () =>
          this.entries.get().includes(entry) && entry.session.revision === revision && entry.session.doc === snapshot && entry.name === name)
      } catch (error) {
        void this.options.transport.end(entry.baseUrl, descriptor.sessionId).catch(() => undefined)
          .finally(() => { if (connection) invalidatePageReads(connection) })
        throw error
      }
    } finally { if (connection) invalidatePageReads(connection); this.pending.delete(id) }
  }

  async join(sessionId: string, stillWanted: () => boolean = () => true): Promise<BoardEntry> {
    if (this.disposed) throw new Error('Board workspace is closed')
    const baseUrl = this.options.backend()
    if (baseUrl === undefined) throw new Error('No Dinkster backend connected')
    const existing = this.entries.get().find((entry) =>
      entry.baseUrl === baseUrl && entry.shared?.descriptor.sessionId === sessionId)
    if (existing) return existing
    const key = `join:${sessionId}`
    if (this.pending.has(key)) throw new Error('Joining this Board is already in progress')
    this.pending.add(key)
    const epoch = this.epoch
    try {
      const descriptor = await this.options.transport.get(baseUrl, sessionId)
      if (!descriptor) throw new Error('That Board session no longer exists')
      if (this.entries.get().some((entry) => entry.id === descriptor.documentId))
        throw new Error('This Board is already open; close it before joining another session')
      return await this.adopt(descriptor, baseUrl, () =>
        stillWanted() && (this.cancellations.get(descriptor.documentId) ?? 0) <= epoch &&
        this.options.backend() === baseUrl && !this.entries.get().some((entry) => entry.id === descriptor.documentId))
    } finally { this.pending.delete(key) }
  }

  private async adopt(
    descriptor: CollabSessionDescriptor, baseUrl: string, current: () => boolean,
  ): Promise<BoardEntry> {
    if (descriptor.documentKind !== 'board' || descriptor.scope !== this.scope)
      throw new Error('That session does not belong to this project\'s Boards')
    const assertCurrent = () => {
      if (this.disposed || !current()) throw new Error('Board changed while joining; the current document was kept')
    }
    assertCurrent()
    const transport = this.options.transport
    const actorId = await transport.bindActor?.(baseUrl, descriptor.sessionId, this.options.actorId) ?? this.options.actorId
    assertCurrent()
    const connection = transport.connect({ baseUrl, sessionId: descriptor.sessionId, actorId })
    let session: SharedBoardSession | undefined
    const cancel = () => { if (session) session.close(); else connection.close() }
    this.adopting.set(cancel, descriptor.documentId)
    try {
      session = await connectSharedBoardSession(connection, descriptor, {
        actorId, onConflict: ({ message }) => this.options.onConflict(descriptor.documentId, message),
      })
      assertCurrent()
      await session.settle()
      assertCurrent()
      if (session.status.get() === 'closed' || session.status.get() === 'error')
        throw new Error('The shared Board could not be opened')
      const key = JSON.stringify([baseUrl, descriptor.documentId])
      if (session.title.get() !== undefined) this.titles.set(key, session.title.get()!)
      const titles = this.titles
      const sharedSession = session
      const presence = new PresenceChannel(session, actorId)
      const entry: BoardEntry = {
        id: descriptor.documentId, baseUrl, session, shared: { descriptor, session, presence },
        get name() { return sharedSession.title.get() ?? titles.get(key) },
        get title() { return this.name ?? t('board.title') },
      }
      this.cancelImports(entry.id)
      this.entries.update((entries) => entries.some((candidate) => candidate.id === entry.id)
        ? entries.map((candidate) => candidate.id === entry.id ? entry : candidate) : [...entries, entry])
      return entry
    } catch (error) {
      cancel()
      throw error
    } finally { this.adopting.delete(cancel) }
  }

  leave(id: string): void {
    const entry = this.entries.get().find((entry) => entry.id === id)
    if (!entry?.shared) return
    const key = JSON.stringify([entry.baseUrl, id])
    if (entry.name !== undefined) this.titles.set(key, entry.name)
    const titles = this.titles
    const local: BoardEntry = {
      id, baseUrl: entry.baseUrl, session: createLocalBoardSession(entry.session.doc),
      get name() { return titles.get(key) },
      get title() { return this.name ?? t('board.title') },
    }
    this.cancelImports(id)
    entry.shared.presence.dispose()
    entry.shared.session.close()
    this.entries.update((entries) => entries.map((candidate) => candidate === entry ? local : candidate))
  }

  async end(id: string): Promise<void> {
    const entry = this.entries.get().find((entry) => entry.id === id)
    if (!entry?.shared) throw new Error('This Board is not shared')
    const connection = this.options.mediaConnection(entry.baseUrl)
    if (connection) invalidatePageReads(connection)
    try { await this.options.transport.end(entry.baseUrl, entry.shared.descriptor.sessionId) }
    finally { if (connection) invalidatePageReads(connection) }
    if (this.entries.get().includes(entry)) this.leave(id)
  }

  close(id: string): void {
    this.cancellations.set(id, ++this.epoch)
    for (const [cancel, owner] of this.adopting) if (owner === id) cancel()
    this.cancelImports(id)
    const entry = this.entries.get().find((entry) => entry.id === id)
    entry?.shared?.presence.dispose()
    entry?.shared?.session.close()
    this.saved.delete(id)
    this.viewports.delete(id)
    this.entries.update((entries) => entries.filter((entry) => entry.id !== id))
  }

  dispose(): void {
    this.disposed = true
    this.opening.clear()
    this.saved.clear()
    this.titles.clear()
    this.viewports.clear()
    for (const abort of this.importing.keys()) abort.abort()
    for (const cancel of this.adopting.keys()) cancel()
    for (const entry of this.entries.get()) {
      entry.shared?.presence.dispose()
      entry.shared?.session.close()
    }
    this.entries.set([])
  }
}
