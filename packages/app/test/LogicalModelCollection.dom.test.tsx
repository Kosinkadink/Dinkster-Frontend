// @vitest-environment happy-dom

import { render } from 'solid-js/web'
import { createSignal } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setLocale, type AssetRef } from '@dinkster/core'
import { CollectionPanel } from '../src/CollectionPanel.js'
import '../src/locale.js'
import {
  logicalModelAssetRefOf,
  logicalModelCollectionSource,
  logicalModelEntries,
  logicalModelEntrySelectable,
  logicalModelEntryVisible,
  logicalModelPickDetailOf,
  modelVersionName,
} from '../src/asset-browser/logical-model-collection-source.js'
import type { LogicalModel, LogicalModelVariant } from '../src/asset-browser/logical-model.js'

const A = `blake3:${'a'.repeat(64)}`
const B = `blake3:${'b'.repeat(64)}`

const variant = (overrides: Partial<LogicalModelVariant> = {}): LogicalModelVariant => ({
  variantId: A,
  logicalId: 'fixture:model',
  size: 2048,
  digest: A,
  providers: [{ sourceId: 'fixture', sourceKind: 'provider', label: 'Fixture' }],
  availability: 'installed',
  compatibility: { status: 'unknown' },
  localRef: { digest: A, name: 'model.safetensors', size: 2048, mediaType: 'application/x-safetensors', virtualPath: 'models/model.safetensors' },
  conflicts: [],
  ...overrides,
})

const withoutLocalRef = (value: LogicalModelVariant): LogicalModelVariant => {
  const { localRef: _localRef, ...rest } = value
  return rest
}

const model = (variants: readonly LogicalModelVariant[], overrides: Partial<LogicalModel> = {}): LogicalModel => ({
  logicalId: 'fixture:model',
  displayName: 'Model',
  kind: 'model/checkpoint',
  aliases: ['model.safetensors', 'renamed.safetensors'],
  variants,
  ...overrides,
})

afterEach(() => {
  document.body.replaceChildren()
  setLocale('en')
  vi.restoreAllMocks()
})

async function mount(models: readonly LogicalModel[], multi = false) {
  const root = document.createElement('div')
  document.body.append(root)
  const source = logicalModelCollectionSource(() => models)
  const pick = vi.fn()
  const [selected, setSelected] = createSignal<readonly AssetRef[]>([])
  render(() => <CollectionPanel
    sources={[source]}
    variant="select"
    defaultMode="list"
    searchPriority="primary"
    searchLabel="Search models"
    searchPlaceholder="Search models"
    pick={{
      pickable: logicalModelEntrySelectable,
      visible: logicalModelEntryVisible,
      multi,
      selected: (entry) => {
        const ref = logicalModelAssetRefOf(entry)
        return ref !== undefined && selected().some((item) => item.digest === ref.digest)
      },
      onPick: (entry) => {
        const ref = logicalModelAssetRefOf(entry)
        const detail = logicalModelPickDetailOf(entry)
        pick(ref, detail)
        if (ref !== undefined) setSelected([ref])
      },
    }}
  />, root)
  await vi.waitFor(() => expect(root.querySelector('[data-testid="collection-items"]')).not.toBeNull())
  return { root, pick }
}

describe('logical model CollectionPanel adapter', () => {
  it('names versions by the subfolder that tells them apart, and by the whole path only when none does', () => {
    const at = (digest: string, path: string) => variant({ variantId: digest, digest, localRef: { digest, name: 'dreamshaperXL_v21.safetensors', size: 2048, mediaType: 'application/x-safetensors', virtualPath: `mounts/checkpoints/${path}` } })
    const split = model([at(A, 'sdxl/dreamshaperXL_v21.safetensors'), at(B, 'sd15/dreamshaperXL_v21.safetensors')])
    expect(split.variants.map((version) => modelVersionName(split, version))).toEqual(['sdxl', 'sd15'])
    const shared = model([at(A, 'sdxl/dreamshaperXL_v21.safetensors'), at(B, 'sdxl/dreamshaperXL_v21_copy.safetensors')])
    expect(shared.variants.map((version) => modelVersionName(shared, version))).toEqual(['sdxl/dreamshaperXL_v21.safetensors', 'sdxl/dreamshaperXL_v21_copy.safetensors'])
  })


  it('keeps same-id variants with different digests as distinct collection rows', () => {
    const entries = logicalModelEntries([model([
      variant({ variantId: 'fp16', digest: A }),
      variant({ variantId: 'fp16', digest: B, localRef: { digest: B, name: 'other.safetensors', size: 4096, mediaType: 'application/x-safetensors', virtualPath: 'models/other.safetensors' } }),
    ])])
    const children = entries[0]!.children!

    expect(children).toHaveLength(2)
    expect(new Set(children.map((entry) => entry.id)).size).toBe(2)
  })

  it('renders model variants through the shared list with compact row facts and multi-select semantics', async () => {
    const mounted = await mount([
      model([variant()]),
      model([
        variant({ variantId: A, localRef: { digest: A, name: 'left.safetensors', size: 2048, mediaType: 'application/x-safetensors', virtualPath: 'left.safetensors' } }),
        variant({ variantId: B, digest: B, localRef: { digest: B, name: 'right.safetensors', size: 4096, mediaType: 'application/x-safetensors', virtualPath: 'right.safetensors' } }),
      ], { logicalId: 'fixture:other', displayName: 'Other model', aliases: ['hidden-alias'] }),
    ], true)

    expect(mounted.root.querySelector('[data-testid="collection-panel"]')).not.toBeNull()
    expect(mounted.root.querySelector('[data-testid="collection-items"]')?.getAttribute('data-mode')).toBe('list')
    expect(mounted.root.querySelector('[role="listbox"]')?.getAttribute('aria-multiselectable')).toBe('true')
    expect(mounted.root.querySelectorAll('[data-testid="collection-group"]')).toHaveLength(1)
    expect(mounted.root.querySelectorAll('[data-testid="collection-entry"]')).toHaveLength(3)
    expect(mounted.root.textContent).toContain('Model')
    expect(mounted.root.textContent).toContain('Other model')
    expect(mounted.root.textContent).toContain('left.safetensors')
    expect(mounted.root.textContent).toContain('right.safetensors')
    expect(mounted.root.textContent).toContain('2 KB')
    expect(mounted.root.textContent).toContain('installed')
    expect(mounted.root.textContent).not.toContain('hidden-alias')
    expect(mounted.root.textContent).not.toContain(A.slice(0, 15))
    expect(mounted.root.textContent).not.toContain('Fixture')
    expect(mounted.root.textContent).not.toContain('Choose variant')
  })

  it('filters shared rows by model name, alias, or variant file name', async () => {
    const mounted = await mount([
      model([variant()]),
      model([variant({ variantId: B, digest: B, localRef: { digest: B, name: 'other.safetensors', size: 2048, mediaType: 'application/x-safetensors', virtualPath: 'other.safetensors' } })], {
        logicalId: 'fixture:other', displayName: 'Other', aliases: [],
      }),
    ])
    const search = mounted.root.querySelector<HTMLInputElement>('[data-testid="collection-search"]')!
    expect(search.placeholder).toBe('Search models')
    expect(mounted.root.querySelectorAll('[data-testid="collection-entry"]')).toHaveLength(2)

    search.value = 'renamed'
    search.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await vi.waitFor(() => expect(mounted.root.querySelectorAll('[data-testid="collection-entry"]')).toHaveLength(1))
    expect(mounted.root.textContent).toContain('Model')
    expect(mounted.root.textContent).not.toContain('Other')

    search.value = 'other.safetensors'
    search.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await vi.waitFor(() => expect(mounted.root.textContent).toContain('Other'))
    expect(mounted.root.querySelectorAll('[data-testid="collection-entry"]')).toHaveLength(1)
  })

  it('stages installed rows with the shared selected ring and keeps informational rows selectable', async () => {
    const downloadable = withoutLocalRef(variant({ availability: 'downloadable' }))
    const mounted = await mount([model([variant()]), model([downloadable], { logicalId: 'fixture:remote', displayName: 'Remote' })], true)
    const installed = [...mounted.root.querySelectorAll<HTMLElement>('[data-testid="collection-entry"]')]
      .find((entry) => entry.textContent?.includes('Model'))!
    const remote = [...mounted.root.querySelectorAll<HTMLElement>('[data-testid="collection-entry"]')]
      .find((entry) => entry.textContent?.includes('Remote'))!

    remote.click()
    expect(remote.hasAttribute('aria-disabled')).toBe(false)
    expect(mounted.pick).toHaveBeenCalledWith(undefined, expect.objectContaining({ modelName: 'Remote' }))
    expect(remote.classList.contains('selected')).toBe(false)
    installed.click()
    expect(mounted.pick).toHaveBeenCalledWith(variant().localRef, expect.objectContaining({ modelName: 'Model' }))
    expect(installed.classList.contains('selected')).toBe(true)
    expect(installed.getAttribute('aria-selected')).toBe('true')
  })
})
