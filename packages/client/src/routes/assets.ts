import {
  adoptedImageDocument,
  IMAGE_DOCUMENT_MEDIA_TYPE,
  type AdoptedImageDocument,
} from '../dinkster-wire.js'
import {
  callRoute,
  routeFailure,
  type RouteMethods,
  type RouteTransport,
} from '../http-endpoint.js'

export class AssetsRoutes implements RouteMethods<'assets'> {
  constructor(private readonly transport: RouteTransport) {}

  async uploadImageDocument(
    bytes: Blob | ArrayBuffer | Uint8Array | string,
    options: {
      readonly scope: string
      readonly expectedDigest?: string
      readonly signal?: AbortSignal
    },
  ): Promise<AdoptedImageDocument> {
    const res = await callRoute(
      this.transport,
      'assets',
      'uploadImageDocument',
      {
        query: { scope: options.scope },
        headers: {
          'Content-Type': IMAGE_DOCUMENT_MEDIA_TYPE,
          ...(options.expectedDigest === undefined
            ? {}
            : { 'X-Dinkster-Digest': options.expectedDigest }),
        },
        rawBody: bytes as BodyInit,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
    )
    const adopted = adoptedImageDocument(await res.json())
    if (
      adopted === undefined ||
      (options.expectedDigest !== undefined &&
        adopted.digest !== options.expectedDigest)
    )
      throw routeFailure(
        'assets',
        'uploadImageDocument',
        res.status,
        'Malformed response.',
      )
    return adopted
  }
}
