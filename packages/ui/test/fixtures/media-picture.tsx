import { createSignal } from 'solid-js'
import { render } from '../render.js'
import { CanvasEditorPicture } from '../../src/canvas-editor.js'
import {
  CanvasMediaPicture,
  setCanvasMediaBlobLoader,
} from '../../src/canvas-media.js'

setCanvasMediaBlobLoader((url, signal) =>
  fetch(url, { signal }).then((res) => {
    if (!res.ok) throw new Error(String(res.status))
    return res.blob()
  }),
)

const thumbnailCache = new Map<string, readonly string[]>()

export function mount(src: string, fallbackSrc: string) {
  const [seek, setSeek] = createSignal(0)
  const [failed, setFailed] = createSignal(false)
  const [thumbnails, setThumbnails] = createSignal(0)
  const container = document.createElement('div')
  container.style.width = '320px'
  document.body.replaceChildren(container)
  const dispose = render(
    () => (
      <>
        <CanvasEditorPicture resizeLabel="Picture height">
          <CanvasMediaPicture
            src={src}
            fallbackSrc={fallbackSrc}
            video
            sourceFps={24}
            sourceBox={{ x: 0, y: 0, width: 64, height: 64 }}
            seek={seek()}
            thumbnailCache={thumbnailCache}
            onError={() => setFailed(true)}
            onThumbnails={(frames) => setThumbnails(frames.length)}
          />
        </CanvasEditorPicture>
        <output>
          {failed() ? 'Picture unavailable' : `${thumbnails()} thumbnails`}
        </output>
      </>
    ),
    container,
  )
  return { setSeek, dispose, thumbnails }
}
