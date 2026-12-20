import { createSignal } from 'solid-js'
import { render } from '../render.js'
import { ProductTile } from '../../src/controls.js'
import { ProductImage } from '../../src/image.js'

export function mount() {
  const host = document.createElement('div')
  document.body.replaceChildren(host)
  render(() => <div class="dinkster-tile-grid" data-size="narrow">
    {['/templates/diner.jpg', '/missing-output.png'].map((src, index) => {
      const [failed, setFailed] = createSignal(false)
      return <ProductTile
        label={`Output ${index + 1}`}
        picture={!failed() ? <ProductImage src={src} alt="" loading="lazy"
          onError={() => setFailed(true)} /> : undefined}
        empty={<span>File unavailable</span>}
        onClick={() => undefined}
      />
    })}
  </div>, host)
}
