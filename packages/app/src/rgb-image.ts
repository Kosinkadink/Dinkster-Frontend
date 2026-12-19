import { createGlslMirrorRunner } from './mirror-glsl-runner.js'

/** Drop alpha before compositing so fully transparent pixels keep their original RGB. */
export async function decodeRgbImage(payload: Blob, signal?: AbortSignal): Promise<ImageData | undefined> {
  const bitmap = await createImageBitmap(payload, { premultiplyAlpha: 'none' }).catch(() => undefined)
  if (bitmap === undefined) return undefined
  const runner = createGlslMirrorRunner()
  try {
    if (signal?.aborted || bitmap.width > 4096 || bitmap.height > 4096) return undefined
    const rendered = runner.renderDisplay({
      source: '#version 300 es\nprecision highp float;\nuniform sampler2D u_image;\nout vec4 color;\nvoid main() { color = vec4(texelFetch(u_image, ivec2(gl_FragCoord.xy), 0).rgb, 1.0); }',
      images: [{ name: 'u_image', image: bitmap }], scalars: [], width: bitmap.width, height: bitmap.height,
    })
    if (rendered || typeof VideoFrame === 'undefined') return rendered
    // Without WebGL, read the native bytes. Drawing into a 2D canvas first
    // would erase RGB at zero alpha, as would requesting a format conversion.
    const frame = new VideoFrame(bitmap, { timestamp: 0, alpha: 'discard' })
    try {
      const format = frame.format
      if (format !== 'BGRX' && format !== 'RGBX') return undefined
      const pixels = new ImageData(bitmap.width, bitmap.height)
      const data = pixels.data
      await frame.copyTo(data)
      for (let i = 0; i < data.length; i += 4) {
        if (format === 'BGRX') {
          const blue = data[i]!
          data[i] = data[i + 2]!
          data[i + 2] = blue
        }
        data[i + 3] = 255
      }
      return pixels
    } finally {
      frame.close()
    }
  } finally {
    bitmap.close()
    runner.dispose()
  }
}
