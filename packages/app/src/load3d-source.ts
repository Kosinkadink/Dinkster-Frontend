import { asNodeId, asPortId, buildRerouteIndex, inputsOf, portRefKey, occurrencesForView, occurrenceWalker, parseAssetTypeId, parseTypedLiteralWire, type CompileArtifact, type OccurrencePlace, type ExecutionRef, type Json, type SchemaResolver, type WidgetParts, type WorkflowDocument } from '@dinkster/core'
import { viewInstancePath, type AppState, type Backend, type Tab } from './app-state.js'
import { liveExactnessFor } from './companion-display.js'
import { validFile3dAsset as validAsset, file3dFormatFromBytes as formatFromBytes, isGaussianPly } from './file3d-preview.js'
import type { Model3dLoadOptions } from './model3d-viewer.js'
import { assetView } from './asset-view.js'

/**
 * Why a Load 3D viewport has no model to show: the backend has no 3D
 * authoring, no model is chosen, a wired model is not known until a run
 * brings it, or the model cannot be read.
 */
export type Load3dSourceProblem = 'native' | 'noModel' | 'notKnown' | 'unavailable'

export class Load3dSourceError extends Error {
  /** `modelWired`: the model itself is what a wire brings, not only the camera, placement or size. */
  constructor(readonly problem: Load3dSourceProblem, readonly modelWired = false) {
    super(problem)
  }
}

/** A Load 3D viewport's model, read and ready to mount. */
export interface Load3dSource {
  readonly signal?: AbortSignal
  readonly src: string
  readonly mime: string
  readonly options: Model3dLoadOptions
  /** A row the viewport reads, by the part its widget names: the node's own value, or what its wire brought. */
  readonly inputValue: (part: string) => Json | undefined
  /** Whether the model is the one a wire brought in the last run. */
  readonly modelWired: boolean
  /** Whether what was read still holds: the same backend and the same run. */
  readonly current: () => boolean
  /** Releases the model's object URLs, once nothing reads them any more. */
  readonly release: () => void
}

const object = (value: unknown): Record<string, Json> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, Json> : {}

const FILE_3D_TYPES = ['FILE_3D', 'FILE_3D_GLB', 'FILE_3D_GLTF', 'FILE_3D_FBX', 'FILE_3D_OBJ', 'FILE_3D_STL', 'FILE_3D_USDZ',
  'FILE_3D_PLY', 'FILE_3D_SPLAT', 'FILE_3D_SPZ', 'FILE_3D_KSPLAT', 'FILE_3D_SPLAT_ANY', 'FILE_3D_POINT_CLOUD_ANY']

/**
 * Reads the model a Load 3D viewport shows: the node's model file, or the
 * model, camera and placement a wire brought in the last run, which must be
 * exactly the run of the current workflow. Aborting `signal` stops the
 * read; a read that fails releases what it fetched, and one that succeeds
 * leaves that to the caller.
 */
export async function openLoad3dSource(app: AppState, owner: Tab | {
  readonly document: WorkflowDocument
  readonly backend: Backend
  readonly resolve: SchemaResolver
  readonly inputs: CompileArtifact['prompt'][string]['inputs']
  readonly current: () => boolean
}, at: OccurrencePlace & {
  readonly nodeId: string
  readonly parts: WidgetParts | undefined
  readonly observe?: (connection: import('@dinkster/client').DinksterConnection, digest: string) => void
}, signal: AbortSignal): Promise<Load3dSource> {
  const tab = 'store' in owner ? owner : undefined
  const backend = 'store' in owner ? app.backendForTab(owner) : owner.backend
  if (backend.protocol !== 'dinkster') throw new Load3dSourceError('native')
  const document = 'store' in owner ? owner.store.doc : owner.document
  const graph = document.graphs[at.graphId]
  const node = graph?.nodes[at.nodeId]
  const index = graph === undefined ? undefined : buildRerouteIndex(graph)
  const resolveSchema = 'store' in owner ? app.registryForTab(owner)?.resolve : owner.resolve
  const walker = resolveSchema === undefined ? undefined : occurrenceWalker(document, resolveSchema)
  const sourceOf = (row: string) => walker?.sourceOf({ ...at, endpoint: { node: asNodeId(at.nodeId), tap: asPortId(row) } })
  const parts = at.parts
  const rowOf = (part: string): string | undefined => parts === undefined ? undefined
    : Object.hasOwn(parts.writes, part) ? parts.writes[part] : Object.hasOwn(parts.reads, part) ? parts.reads[part] : undefined
  const resolved = new Map<string, Json>()
  const inputValue = (part: string): Json | undefined => {
    const row = rowOf(part)
    if (row === undefined) return undefined
    const source = 'store' in owner ? sourceOf(row) : undefined
    // A row left at its default holds no value; the run receives the default.
    const value = 'store' in owner
      ? source === undefined ? undefined : source.kind === 'literal' ? source.value : resolved.get(part)
      : owner.inputs[row] as Json | undefined
    const typed = value === undefined ? undefined : parseTypedLiteralWire(value)
    return typed === undefined ? value : typed.value
  }
  const urls: string[] = []
  const lifetime = new AbortController()
  const cleanups: (() => void)[] = []
  const release = (): void => {
    cleanups.splice(0).forEach((cleanup) => cleanup())
    urls.splice(0).forEach((url) => URL.revokeObjectURL(url))
  }
  cleanups.push(backend.connection.principalGeneration.subscribe(() => { lifetime.abort(); release() }))
  signal = AbortSignal.any([signal, lifetime.signal])
  const backendCurrent = (): boolean => 'store' in owner
    ? app.backendForTab(owner).connection === backend.connection : owner.current()
  let current = (): boolean => !signal.aborted && backendCurrent()
  const unavailable = () => new Load3dSourceError('unavailable')
  try {
    const inputs = ['model_3d', 'model_file', 'camera_info', 'model_3d_info', 'width', 'height']
    if (!('store' in owner)) {
      const wired = inputs.filter((part) => {
        const row = rowOf(part)
        const value = row === undefined ? undefined : owner.inputs[row]
        return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && typeof value[1] === 'number'
      })
      if (wired.length > 0) throw new Load3dSourceError('notKnown', wired.includes('model_3d') || wired.includes('model_file'))
    }
    const producers = tab === undefined ? [] : inputs.flatMap((inputId) => {
      const row = rowOf(inputId)
      const source = row === undefined ? undefined : sourceOf(row)
      return source?.kind === 'producer' ? [{ inputId, source }] : []
    })
    let producerExecution: ExecutionRef | undefined
    if (tab !== undefined && producers.length > 0) {
      const execution = app.executionForTab(tab)
      const ran = execution?.artifact
      if (!execution || execution.status !== 'completed' || !ran) {
        throw new Load3dSourceError('notKnown', producers.some(({ inputId }) => inputId === 'model_3d' || inputId === 'model_file'))
      }
      const compiled = app.compilePreviews.compileTabCached(tab)
      const compiledArtifact = compiled?.ok ? compiled.artifact : undefined
      const path = viewInstancePath(tab)
      const exact = liveExactnessFor(compiledArtifact, ran)
      if (!compiledArtifact || !exact || !path
        || execution.ref.connection !== backend.id || ran.connection !== backend.id || compiledArtifact.connection !== backend.id
        || ran.snapshot.lineage !== tab.store.doc.lineage || compiledArtifact.snapshot.lineage !== tab.store.doc.lineage) throw unavailable()
      producerExecution = execution.ref
      const values = backend.connection.values()
      current = () => {
        const navigation = viewInstancePath(tab)
        const fresh = app.compilePreviews.compileTabCached(tab)
        return !signal.aborted && navigation?.length === path.length
          && navigation.every((id, at) => id === path[at])
          && fresh?.ok === true && fresh.artifact.schemaHash === compiledArtifact.schemaHash
          && app.executionForTab(tab)?.key === execution.key
          && backendCurrent() && backend.connection.values() === values
      }
      const runtimeIds = new Set([
        ...Object.keys(ran.prompt), ...Object.keys(execution.nodes), ...Object.keys(execution.outputs),
        ...Object.keys(execution.previews), ...Object.keys(execution.blockedNodes ?? {}), ...Object.keys(execution.expandedNodes ?? {}),
        ...execution.activities.map((entry) => entry.nodeId), ...execution.artifacts.map((entry) => entry.nodeId),
        ...execution.logs.flatMap((entry) => entry.runtimeNodeId === undefined ? [] : [entry.runtimeNodeId]),
        ...(execution.valueDiagnostics ?? []).map((entry) => entry.nodeId),
      ])
      for (const { inputId, source } of producers) {
        // A producer read across a subgraph wall ran in its own occurrence.
        const ids = occurrencesForView({ instancePath: source.instancePath ?? at.instancePath, runtimeIds,
          toSource: ran.provenance.toSource }).own.get(asNodeId(source.node)) ?? []
        if (!current() || !ids.length || ids.some((id) => !exact(id)
          || compiledArtifact.provenance.toSource[id] === undefined || compiledArtifact.provenance.toSource[id] !== ran.provenance.toSource[id])) throw unavailable()
        const candidates = await Promise.all(ids.map(async (id) => {
          const query = { jobId: execution.ref.prompt, nodeId: id, outputId: ran.provenance.outputAliases?.[id]?.[source.output] ?? source.output }
          const peek = await values.peek(query, { signal })
          if (!peek.available) throw unavailable()
          return { query, peek }
        }))
        if (!current()) throw unavailable()
        const first = candidates[0]!
        if (candidates.some(({ peek }) => peek.descriptor.fingerprint !== first.peek.descriptor.fingerprint
          || peek.descriptor.typeId !== first.peek.descriptor.typeId)) throw unavailable()
        if (inputId === 'model_file') {
          const descriptor = first.peek.descriptor
          const ref = descriptor.meta
          if ((descriptor.typeId !== 'ASSET' && parseAssetTypeId(descriptor.typeId) === undefined) || !validAsset(ref)
            || candidates.some(({ peek }) => !validAsset(peek.descriptor.meta) || Object.keys(object(ref)).some((key) =>
              object(peek.descriptor.meta)[key] !== object(ref)[key]))) throw unavailable()
          resolved.set(inputId, ref as Json)
        } else if (inputId === 'width' || inputId === 'height') {
          const value = first.peek.descriptor.value
          if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 4096
            || candidates.some(({ peek }) => peek.descriptor.value !== value)) throw unavailable()
          resolved.set(inputId, value)
        } else {
          const kind = inputId === 'model_3d' ? 'manifest' : 'json'
          const advertised = first.peek.renditions.find((entry) => entry.kind === kind && entry.mime === 'application/json')
          if (!advertised || (inputId === 'model_3d' ? !FILE_3D_TYPES.includes(first.peek.descriptor.typeId)
            : first.peek.descriptor.typeId !== (inputId === 'camera_info' ? 'LOAD3D_CAMERA' : 'LOAD3D_MODEL_INFO'))) throw unavailable()
          const value = await values.read(first.query, first.peek.descriptor, async () => {
            if (!current()) throw unavailable()
            const result = await values.rendition(first.query, kind, { signal, descriptor: first.peek.descriptor,
              ...(advertised.version === undefined ? {} : { rendererVersion: advertised.version }) })
            if (!current() || !result.available || result.mime !== 'application/json'
              || result.fingerprint !== first.peek.descriptor.fingerprint) throw unavailable()
            return JSON.parse(new TextDecoder().decode(result.bytes)) as Json
          })
          if (!current()) throw unavailable()
          resolved.set(inputId, value)
        }
        if (!current()) throw unavailable()
      }
    }
    // A wire whose value is not known leaves the viewport without its input.
    for (const inputId of inputs) {
      const row = rowOf(inputId)
      const key = node === undefined || row === undefined ? undefined : portRefKey({ node: node.id, port: asPortId(row) })
      const wired = key !== undefined && (index?.inputDriverOf.has(key) || index?.netSourceOf.has(key) || sourceOf(row!)?.kind === 'producer')
      if (wired && inputValue(inputId) === undefined) throw unavailable()
    }
    const manifest = inputValue('model_3d')
    const file3d = object(manifest)
    const resourcesValue = file3d.resources
    const resourceRefs = Object.entries(object(resourcesValue))
    if (manifest !== undefined && (
      typeof file3d.format !== 'string' || !/^[a-z0-9]*$/.test(file3d.format)
      || Object.keys(file3d).some((key) => !['format', 'source', 'resources'].includes(key))
      || [file3d.source, ...resourceRefs.map(([, ref]) => ref)].some((ref) => !validAsset(ref))
      || (resourcesValue !== undefined && (resourcesValue === null || typeof resourcesValue !== 'object' || Array.isArray(resourcesValue)))
      || resourceRefs.some(([name]) => !name || name.split('/').some((part) => !part || part === '.' || part === '..')
        || /[\\:%?#\u0000]/.test(name))
    )) throw unavailable()
    const model = object(manifest === undefined ? inputValue('model_file') : file3d.source)
    const modelRow = rowOf(manifest === undefined ? 'model_file' : 'model_3d')
    const modelExecution = modelRow !== undefined && sourceOf(modelRow)?.kind === 'producer' ? producerExecution : undefined
    const assetUrl = async (ref: Record<string, Json>) => {
      if (ref.verification === 'unverified' && (typeof ref.localBinding !== 'string' || !ref.localBinding || 'digest' in ref)) throw unavailable()
      if (ref.verification !== 'unverified' && typeof ref.digest !== 'string') throw new Load3dSourceError('noModel')
      if (!current()) throw unavailable()
      if (modelExecution && typeof ref.digest === 'string') at.observe?.(backend.connection, ref.digest)
      const asset = ref.verification === 'unverified' ? undefined : assetView(backend.connection, ref.digest as string)
      if (ref.verification !== 'unverified' && !asset) throw unavailable()
      if (asset) {
        const revoked = () => { lifetime.abort(); release() }
        asset.signal.addEventListener('abort', revoked, { once: true })
        cleanups.push(() => asset.signal.removeEventListener('abort', revoked))
        if (!asset.current()) { revoked(); throw unavailable() }
      }
      const bytes = modelExecution !== undefined
        ? await app.readFile3dAssetForExecution(modelExecution, ref, signal)
        : ref.verification === 'unverified'
          ? await backend.connection.fetchLocalAssetBytes(ref.localBinding as string, signal)
          : await asset!.bytes(signal)
      if (!current() || !bytes) throw unavailable()
      const url = URL.createObjectURL(new Blob([bytes], { type: String(ref.mediaType ?? 'application/octet-stream') }))
      urls.push(url)
      return { url, bytes: new Uint8Array(bytes) }
    }
    const primary = await assetUrl(model)
    const unspecified = manifest !== undefined && file3d.format === ''
    const format = unspecified ? formatFromBytes(primary.bytes)
      : typeof file3d.format === 'string' ? file3d.format : String(model.name ?? '').split('.').pop()?.toLowerCase()
    if (unspecified && !format) throw unavailable()
    const resources: Record<string, string> = Object.create(null)
    for (const [name, ref] of resourceRefs) resources[name] = (await assetUrl(object(ref))).url
    const gaussian = unspecified && format === 'ply' && isGaussianPly(primary.bytes)
    const mime = format === 'gltf' ? 'model/gltf+json' : unspecified ? gaussian ? 'model/ply' : 'application/octet-stream' : String(model.mediaType ?? 'model/gltf-binary')
    const nodeSchema = node === undefined ? undefined : resolveSchema?.(node.type)
    const pointCloud = nodeSchema !== undefined && inputsOf(nodeSchema).some((input) =>
      input.id === rowOf('model_3d') && (input.type.kind === 'concrete' ? input.type.name === 'FILE_3D_POINT_CLOUD_ANY'
        : input.type.kind === 'union' && input.type.names.includes('FILE_3D_POINT_CLOUD_ANY')))
    if (!current()) throw unavailable()
    return { signal, src: primary.url, mime, options: { resources, ...(format ? { format } : {}), pointCloud }, inputValue, modelWired: modelExecution !== undefined, current, release }
  } catch (reason) {
    release()
    throw reason
  }
}
