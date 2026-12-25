import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it } from 'vitest'
import Layers from 'lucide-solid/icons/layers'
import {
  ProductModelList,
  ProductButton,
  type ProductModel,
  type ProductModelListHandle,
} from '@dinkster/ui'
import X from 'lucide-solid/icons/x'

const models: readonly ProductModel[] = [
  {
    id: 'flux',
    name: 'FLUX.1 dev',
    kind: 'Diffusion model',
    versions: [
      {
        id: 'fp8',
        name: 'FP8',
        size: '11.9 GB',
        precision: 'FP8',
        state: 'installed',
        facts: [
          { label: 'File', value: 'flux-dev-fp8.safetensors' },
          { label: 'Folder', value: 'Studio models' },
        ],
      },
      {
        id: 'q4',
        name: 'Q4',
        size: '6.8 GB',
        precision: 'Q4',
        state: 'not-downloaded',
      },
    ],
  },
  {
    id: 'sdxl',
    name: 'SDXL base',
    kind: 'Checkpoint',
    versions: [
      {
        id: 'fp8',
        name: 'FP8',
        size: '6.9 GB',
        state: 'installed',
        facts: [{ label: 'File', value: 'sdxl-base.safetensors' }],
      },
    ],
  },
]

afterEach(() => document.body.replaceChildren())

function button(root: HTMLElement, text: string): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find(
    (element) =>
      element.textContent?.includes(text) ||
      element.getAttribute('aria-label')?.includes(text),
  )
  expect(found, `Button containing ${text}`).toBeDefined()
  return found!
}

describe('ProductModelList', () => {
  it('checks a selected model in place of its size or version count and can leave out the type', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(
      () => (
        <>
          <ProductModelList label="Checked" models={models} checkSelected hideKind
            selected={[{ modelId: 'sdxl', versionId: 'fp8' }, { modelId: 'flux', versionId: 'fp8' }]} />
          <ProductModelList label="Plain" models={models}
            selected={[{ modelId: 'sdxl', versionId: 'fp8' }]} />
          <ProductModelList label="Aligned" models={models} factsLine inlineDetails={false} icon={Layers} />
          <ProductModelList label="States" factsLine models={[{ id: 'base', name: 'base', kind: 'Checkpoint',
            versions: [{ id: 'fp16', name: 'base', precision: 'FP16', size: '2 GB', state: 'not-downloaded' }] }]} />
          <ProductModelList label="Given facts" factsLine hideKind models={[{ ...models[0]!, facts: 'FP8, 11.9 GB' }]} />
        </>
      ),
      root,
    )
    try {
      const [checked, plain, aligned, states, given] = [...root.querySelectorAll('.dinkster-models')]
      // A state after other facts is lower case; a precision keeps its case. Alone, a state stays "Not downloaded" (tested below).
      expect(states!.querySelector('.dinkster-model-summary')?.textContent).toBe('Checkpoint, FP16, 2 GB, not downloaded')
      const row = (list: Element, text: string) => [...list.querySelectorAll('button')].find((element) => element.textContent?.includes(text))!
      expect(checked!.querySelectorAll('.dinkster-model-check')).toHaveLength(2)
      // A row that does not fold keeps the fold arrow's space before its icon, so its text lines up.
      const sdxl = row(aligned!, 'SDXL base')
      expect(sdxl.hasAttribute('aria-expanded')).toBe(false)
      expect(sdxl.querySelectorAll(':scope > svg')).toHaveLength(2)
      expect(checked!.textContent).not.toContain('6.9 GB')
      expect(checked!.textContent).not.toContain('2 versions')
      expect(checked!.textContent).not.toContain('Checkpoint')
      expect(checked!.textContent).not.toContain('Diffusion model')
      expect(plain!.querySelector('.dinkster-model-check')).toBeNull()
      expect(row(plain!, 'SDXL base').getAttribute('aria-pressed')).toBe('true')
      expect(plain!.textContent).toContain('6.9 GB')
      expect(plain!.textContent).toContain('Checkpoint')
      // A model with several versions takes the caller's line in place of its type, before "1 of 2 installed".
      expect(row(given!, 'FLUX.1 dev').querySelector('.dinkster-metadata')?.textContent).toBe('FP8, 11.9 GB, 1 of 2 installed')
    } finally {
      dispose()
    }
  })

  it('inspects field versions by keyboard without committing or downloading and keeps chosen keys controlled', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const versions: ProductModel = {
      ...models[0]!,
      versions: [
        { ...models[0]!.versions[0]!, id: 'fp8:digest-a', name: 'FP8 A' },
        { ...models[0]!.versions[0]!, id: 'fp8:digest-b', name: 'FP8 B' },
        models[0]!.versions[1]!,
        { id: 'missing', name: 'Unavailable version', state: 'unavailable' },
      ],
    }
    const [selected, setSelected] = createSignal([
      { modelId: 'flux', versionId: 'fp8:digest-a' },
      { modelId: 'flux', versionId: 'fp8:digest-b' },
    ])
    const inspected: string[][] = []
    const downloaded: string[][] = []
    let handle: ProductModelListHandle | undefined
    const dispose = render(
      () => (
        <ProductModelList
          label="Field models"
          models={[versions, models[1]!]}
          selected={selected()}
          inlineDetails={false}
          ref={(value) => {
            handle = value
          }}
          onSelect={(modelId, versionId) =>
            inspected.push([modelId, versionId])
          }
          onDownload={(modelId, versionId) =>
            downloaded.push([modelId, versionId])
          }
          onHide={() => {
            throw new Error('Inline field action must not run')
          }}
          renderActions={() => <span>Replacement actions</span>}
        />
      ),
      root,
    )
    const key = (value: string): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', {
        key: value,
        bubbles: true,
        cancelable: true,
      })
      document.activeElement?.dispatchEvent(event)
      return event
    }
    try {
      expect(handle).toBeDefined()
      expect(button(root, 'FLUX.1 dev').textContent).toContain('2 of 4 installed')
      handle!.focusFirst()
      expect(document.activeElement).toBe(button(root, 'FLUX.1 dev'))
      button(root, 'FLUX.1 dev').click()
      key('ArrowDown')
      expect(document.activeElement).toBe(button(root, 'FP8 A'))
      expect(inspected.at(-1)).toEqual(['flux', 'fp8:digest-a'])
      expect(button(root, 'FP8 A').getAttribute('aria-pressed')).toBe('true')
      expect(button(root, 'FP8 B').getAttribute('aria-pressed')).toBe('true')
      expect(button(root, 'FP8 A').hasAttribute('aria-expanded')).toBe(false)
      button(root, 'FP8 A').click()
      expect(root.textContent).not.toContain('flux-dev-fp8.safetensors')
      expect(root.textContent).not.toContain('Hide in this project')
      expect(root.textContent).not.toContain('Replacement actions')
      key('ArrowDown')
      expect(document.activeElement).toBe(button(root, 'FP8 B'))
      key('ArrowDown')
      button(root, 'Q4').click()
      expect(inspected.at(-1)).toEqual(['flux', 'q4'])
      expect(button(root, 'Q4').getAttribute('aria-pressed')).toBe('false')
      key('ArrowDown')
      button(root, 'Unavailable version').click()
      expect(inspected.at(-1)).toEqual(['flux', 'missing'])
      expect(
        button(root, 'Unavailable version').getAttribute('aria-pressed'),
      ).toBe('false')
      expect(downloaded).toEqual([])
      const activeBeforeSelection = document.activeElement
      setSelected([{ modelId: 'flux', versionId: 'fp8:digest-b' }])
      expect(document.activeElement).toBe(activeBeforeSelection)
      expect(button(root, 'FP8 A').getAttribute('aria-pressed')).toBe('false')
      expect(button(root, 'FP8 B').getAttribute('aria-pressed')).toBe('true')
      key('End')
      expect(document.activeElement).toBe(button(root, 'SDXL base'))
      key('Home')
      expect(document.activeElement).toBe(button(root, 'FLUX.1 dev'))
      const escaped: string[] = []
      root.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') escaped.push(event.key)
      })
      expect(key('Escape').defaultPrevented).toBe(false)
      expect(escaped).toEqual(['Escape'])
      const count = inspected.length
      button(root, 'Download').focus()
      expect(key('ArrowDown').defaultPrevented).toBe(false)
      expect(inspected).toHaveLength(count)
      button(root, 'FLUX.1 dev').focus()
      button(root, 'FLUX.1 dev').click()
      key('ArrowDown')
      expect(document.activeElement).toBe(button(root, 'SDXL base'))
    } finally {
      dispose()
    }
  })

  it('expands versions without choosing and preserves both model and version identity for actions', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const chosen: string[][] = []
    const downloaded: string[][] = []
    const [confirming, setConfirming] = createSignal<string>()
    const dispose = render(
      () => (
        <ProductModelList
          label="Models"
          models={models}
          onChoose={(modelId, versionId) => chosen.push([modelId, versionId])}
          onDownload={(modelId, versionId) =>
            downloaded.push([modelId, versionId])
          }
          onHide={(modelId, versionId) =>
            setConfirming(JSON.stringify([modelId, versionId]))
          }
          renderActions={(modelId, versionId) =>
            confirming() === JSON.stringify([modelId, versionId]) ? (
              <ProductButton
                density="panel"
                icon={X}
                onClick={() => setConfirming(undefined)}
              >
                Cancel hiding
              </ProductButton>
            ) : undefined
          }
        />
      ),
      root,
    )
    try {
      expect(root.textContent).not.toContain('flux-dev-fp8.safetensors')
      expect(button(root, 'FLUX.1 dev').textContent).toContain(
        'Diffusion model - 1 of 2 installed',
      )
      button(root, 'FLUX.1 dev').click()
      expect(chosen).toEqual([])
      expect(button(root, 'FLUX.1 dev').getAttribute('aria-expanded')).toBe(
        'true',
      )
      button(root, 'FP8').click()
      expect(root.textContent).toContain('flux-dev-fp8.safetensors')
      expect(chosen).toEqual([['flux', 'fp8']])
      button(root, 'Hide').click()
      expect(root.textContent).toContain('flux-dev-fp8.safetensors')
      expect(root.textContent).toContain('Studio models')
      expect(root.textContent).not.toContain('Hide in this project')
      button(root, 'SDXL base').click()
      expect(root.textContent).toContain('Hide in this project')
      expect(root.textContent).toContain('sdxl-base.safetensors')
      button(root, 'Cancel hiding').click()
      expect(root.textContent).not.toContain('Cancel hiding')
      expect(
        [...root.querySelectorAll('button')].filter(
          (element) => element.textContent === 'Hide in this project',
        ),
      ).toHaveLength(2)
      button(root, 'SDXL base').click()
      button(root, 'Q4').click()
      expect(chosen.at(-1)).toEqual(['sdxl', 'fp8'])
      expect(root.textContent).toContain('Not downloaded')
      expect(button(root, 'Download').textContent).toBe('6.8 GB')
      button(root, 'Download').click()
      expect(downloaded).toEqual([['flux', 'q4']])
      button(root, 'SDXL base').click()
      expect(root.textContent).toContain('sdxl-base.safetensors')
      expect(chosen).toEqual([
        ['flux', 'fp8'],
        ['sdxl', 'fp8'],
        ['sdxl', 'fp8'],
        ['sdxl', 'fp8'],
      ])
    } finally {
      dispose()
    }
  })

  it('updates a live version progress line without enabling selection or an independent download', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const [progress, setProgress] = createSignal<number | undefined>(0.25)
    const chosen: string[][] = []
    const downloaded: string[][] = []
    const dispose = render(
      () => (
        <ProductModelList
          label="Models"
          models={[
            {
              id: 'flux',
              name: 'FLUX.1 dev',
              kind: 'Diffusion model',
              versions: [
                {
                  id: 'fp16',
                  name: 'FP16',
                  state: 'downloading',
                  progress: progress(),
                  message: '6 of 24 GB',
                },
              ],
            },
          ]}
          onChoose={(modelId, versionId) => chosen.push([modelId, versionId])}
          onDownload={(modelId, versionId) =>
            downloaded.push([modelId, versionId])
          }
        />
      ),
      root,
    )
    try {
      expect(root.textContent).toContain('6 of 24 GB')
      expect(
        root
          .querySelector('[role="progressbar"]')
          ?.getAttribute('aria-valuenow'),
      ).toBe('0.25')
      button(root, 'FLUX.1 dev').click()
      setProgress(0.7)
      expect(button(root, 'FLUX.1 dev').hasAttribute('aria-expanded')).toBe(
        false,
      )
      expect(
        root
          .querySelector('[role="progressbar"]')
          ?.getAttribute('aria-valuenow'),
      ).toBe('0.7')
      setProgress(undefined)
      expect(
        root
          .querySelector('[role="progressbar"]')
          ?.hasAttribute('aria-valuenow'),
      ).toBe(false)
      expect(
        [...root.querySelectorAll('button')].some((element) =>
          element.textContent?.includes('Use this model'),
        ),
      ).toBe(false)
      expect(
        [...root.querySelectorAll('button')].some(
          (element) => element.textContent === 'Download',
        ),
      ).toBe(false)
      expect(chosen).toEqual([])
      expect(downloaded).toEqual([])
    } finally {
      dispose()
    }
  })

  it('renders large model lists in pages and loads more on keyboard End navigation', async () => {
    const many: ProductModel[] = Array.from({ length: 150 }, (_, index) => ({
      id: `m-${index}`,
      name: `model-${String(index).padStart(3, '0')}.safetensors`,
      kind: 'Diffusion model',
      versions: [{ id: `v-${index}`, name: 'default', size: '1 GB', state: 'installed' as const }],
    }))
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(
      () => <ProductModelList label="Large library" models={many} pageSize={25} />,
      root,
    )
    try {
      const buttons = () => root.querySelectorAll<HTMLButtonElement>('button.dinkster-row-main')
      expect(buttons()).toHaveLength(25)
      buttons()[0]!.focus()
      buttons()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
      await Promise.resolve()
      expect(buttons()).toHaveLength(150)
      expect(document.activeElement).toBe(buttons()[149])
    } finally {
      dispose()
      root.remove()
    }
  })
})
