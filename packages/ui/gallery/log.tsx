import { ProductLogRow, ProductMiddleText, ProductProgress, ProductSection } from '../src/index.js'

export function LogGallery() {
  return <ProductSection title="Log lines">
    <div class="dinkster-log-feed">
      <ProductLogRow time="13:31:02" source="Run">Queued on Local</ProductLogRow>
      <ProductLogRow time="13:31:05" source="CLIP Text Encode" severity={{ level: 'warning', label: 'Warning' }}>
        Prompt is 91 tokens long; the last 14 are cut off
      </ProductLogRow>
      <ProductLogRow time="13:31:06" source={<ProductMiddleText text="A sampling node with a long descriptive name" />}>
        Step 12 of 30
        <ProductProgress label="Step 12 of 30" value={0.4} />
      </ProductLogRow>
      <ProductLogRow time="13:31:27" source="VAE Decode" severity={{ level: 'error', label: 'Error' }}
        detail={'File "nodes/vae.py", line 214, in decode\n    samples = self.first_stage.decode(latent)'}>
        CUDA out of memory.
      </ProductLogRow>
    </div>
  </ProductSection>
}
