import type { PreviewRect } from '@dinkster/canvas'

let canvas: OffscreenCanvas | undefined

self.onmessage = ({ data }: MessageEvent<{
  image: VideoFrame | ImageBitmap; box: PreviewRect; rect: PreviewRect; fit: PreviewRect
}>) => {
  const { image, box, rect, fit } = data
  canvas ??= new OffscreenCanvas(rect.width, rect.height)
  try {
    const context = canvas.getContext('2d')!
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, box.x, box.y, box.width, box.height, fit.x, fit.y, fit.width, fit.height)
  } finally {
    image.close()
  }
  void canvas.convertToBlob({ type: 'image/jpeg', quality: 0.6 }).then(blob => {
    const reader = new FileReader()
    reader.onloadend = () => self.postMessage(reader.result)
    reader.readAsDataURL(blob)
  }).catch(() => self.postMessage(null))
}
