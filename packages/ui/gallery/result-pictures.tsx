import { BoardStore, emptyBoard } from '@dinkster/core'
import { CollectionImage } from '../../app/src/CollectionImage.js'
import { RunThumbnail } from '../../app/src/RunThumbnail.js'
import {
  CanvasTrimStrip,
  ProductBoard,
  ProductButton,
  ProductImage,
  ProductSection,
} from '../src/index.js'

const wholeFilePicture = (width: number, height: number) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="navy"/><rect x="2" y="2" width="${width - 4}" height="${height - 4}" fill="none" stroke="white" stroke-width="4"/><circle cx="12" cy="12" r="6" fill="red"/><circle cx="${width - 12}" cy="${height - 12}" r="6" fill="yellow"/></svg>`)}`

export function ResultPicturesGallery() {
  const store = new BoardStore(emptyBoard())
  store.dispatch({
    command: 'board.item.add',
    params: {
      items: [
        {
          id: 'missing',
          kind: 'picture',
          rect: { x: 0, y: 0, width: 160, height: 100 },
          asset: {
            digest: `blake3:${'0'.repeat(64)}`,
            name: 'Missing result',
            mediaType: 'image/jpeg',
          },
        },
        {
          id: 'present',
          kind: 'picture',
          rect: { x: 180, y: 0, width: 160, height: 100 },
          asset: {
            digest: `blake3:${'1'.repeat(64)}`,
            name: 'Present result',
            mediaType: 'image/jpeg',
          },
        },
      ],
    },
  })
  return (
    <>
      <ProductSection title="Small result pictures">
        <p class="dinkster-metadata">
          Unavailable pictures retain an accessible name and show only the grey
          picture icon. Loaded pictures keep their normal rendering.
        </p>
        <div class="dinkster-result-picture-examples">
          <ProductImage src="/missing-result.jpg" alt="Missing result" />
          <ProductImage src="/templates/diner.jpg" alt="Present result" />
        </div>
      </ProductSection>
      <ProductSection title="Whole file fitting">
        <p class="dinkster-metadata">Collection, run and board pictures keep both corner marks inside their existing boxes.</p>
        {([['Wide file', 240, 80], ['Tall file', 80, 240]] as const).map(([label, width, height]) => {
          const src = wholeFilePicture(width, height)
          return <ProductSection title={label}>
            <div class="dinkster-result-picture-examples">
              <CollectionImage entry={{ thumbUrl: src }} class="collection-thumb" alt={`${label} collection`} fallback={null} loading="eager" />
              <RunThumbnail url={src} mediaType="image/svg+xml" />
              <ProductImage src={src} alt={`${label} board`} />
            </div>
          </ProductSection>
        })}
        <CanvasTrimStrip start={0} end={10} total={10} startKnown={false} endKnown={false} label="Whole file trim pictures before selection"
          thumbnails={Array.from({ length: 10 }, (_, index) => index % 2 === 0 ? wholeFilePicture(240, 80) : wholeFilePicture(80, 240))}
          format={String} onSeek={() => {}} onMove={() => {}} onEnd={() => {}} />
      </ProductSection>
      <ProductSection title="Board results">
        <ProductBoard
          store={store}
          viewControls={(view) => (
            <div class="canvas-corner-controls">
              <div class="canvas-corner-bar">
                <ProductButton onClick={view.onFit}>Fit to view</ProductButton>
              </div>
            </div>
          )}
          assetUrl={(asset) =>
            asset.name === 'Missing result'
              ? '/missing-result.jpg'
              : '/templates/diner.jpg'
          }
        />
      </ProductSection>
    </>
  )
}
