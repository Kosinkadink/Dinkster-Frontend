import { createGlslMirrorRunner } from './mirror-glsl-runner.js'

/** Drop alpha before compositing so fully transparent pixels keep their original RGB. */
export async function decodeRgbImage(payload: Blob, signal?: AbortSignal): Promise<ImageData | undefined> {
  const bitmap = await createImageBitmap(payload, { premultiplyAlpha: 'none' }).catch(() => undefined)
  if (bitmap === undefined) return undefined
  const runner = createGlslMirrorRunner()
  try {
    if (signal?.aborted || bitmap.width > 4096 || bitmap.height > 4096) return undefined
    return runner.renderDisplay({
      source: '#version 300 es\nprecision highp float;\nuniform sampler2D u_image;\nout vec4 color;\nvoid main() { color = vec4(texelFetch(u_image, ivec2(gl_FragCoord.xy), 0).rgb, 1.0); }',
      images: [{ name: 'u_image', image: bitmap }], scalars: [], width: bitmap.width, height: bitmap.height,
    })
  } finally {
    bitmap.close()
    runner.dispose()
  }
}
