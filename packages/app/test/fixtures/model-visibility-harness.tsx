import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { asConnectionId } from '@dinkster/core'
import { semanticCssRoot } from '../../../core/src/ui/tokens.js'
import { DinksterConnection } from '@dinkster/client'
import { ProductPanel, ProductSection } from '@dinkster/ui'
import { AssetEntrySelection } from '../../src/asset-browser/rail.js'
import { assetEntryOf } from '../../src/asset-browser/collection-adapter.js'
import { initializeProjectScope } from '../../src/projects.js'
import '../../src/fonts.css'
import '../../src/styles.css'
import '@dinkster/ui/styles.css'

document.documentElement.dataset['theme'] = 'dark'
const tokens = document.createElement('style')
tokens.textContent = semanticCssRoot
document.head.append(tokens)
initializeProjectScope('default')
const connection = new DinksterConnection({ id: asConnectionId('rail-harness'), baseUrl: '', clientId: 'harness', project: 'default' })
const ref = { name: 'garden.safetensors', digest: `blake3:${'a'.repeat(64)}`, size: 1073741824,
  mediaType: 'application/x-safetensors', kind: 'model/checkpoint', virtualPath: 'mounts/studio/garden.safetensors' }
const entry = assetEntryOf({ ...ref, id: ref.digest, rawRef: ref, source: { id: 'mount:studio', label: 'studio' } })

function Harness() {
  const [selected, setSelected] = createSignal<typeof entry>()
  setSelected(entry)
  let hidden = false
  const visibility = { api: { models: { hideModel: async (asset: Readonly<Record<string, unknown>>, kind: string) => {
      const state = await connection.api.models.hideModel(asset, kind)
      hidden = true
      return state
    }, unhideModel: async (identity: string) => {
      const state = await connection.api.models.unhideModel(identity)
      hidden = false
      return state
    } } } }
  return <main class="dinkster-root"><ProductPanel fill="quiet">
    <ProductSection title="Model visibility rail harness" description="Shared asset rail with controlled model records; not a production entry point.">
      <AssetEntrySelection entry={selected()} adapters={[]} backendId="rail-harness" backendUrl=""
        connection={connection} visibilityConnection={visibility}
        onVisibilityChanged={() => setSelected(hidden ? undefined : entry)} />
    </ProductSection>
  </ProductPanel></main>
}

const root = document.getElementById('root')!
render(() => <Harness />, root)
root.classList.add('root-shown')
