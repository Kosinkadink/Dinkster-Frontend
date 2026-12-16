import { expect, it, vi } from 'vitest'
import { callRoute, matchRoute, routeUrl } from '../src/http-endpoint.js'
import { AssetsRoutes, localUploadApi } from '../src/routes/index.js'
import { IMAGE_DOCUMENT_MEDIA_TYPE } from '../src/dinkster-wire.js'
import { ProjectsRoutes } from '../src/routes/projects.js'
import { fetchExtensionRouteText } from '../src/extension-transport.js'
import {
  requestFetch,
  subscribeRequestFailures,
  subscribeRequestOutcomes,
} from '../src/request-failure.js'

it('surfaces declared pack route refusals', async () => {
  const signal = new AbortController().signal
  const response = Response.json(
    {
      error: 'precondition-failed',
      message: 'The extension snapshot has changed.',
    },
    { status: 412 },
  )
  await expect(
    fetchExtensionRouteText({
      baseUrl: '/b',
      packId: 'demo',
      routeId: 'policy',
      method: 'GET',
      snapshotDigest: 'old',
      signal,
      fetchFn: async () => response,
    }),
  ).rejects.toMatchObject({
    status: 412,
    code: 'precondition-failed',
    serverMessage: 'The extension snapshot has changed.',
  })
})

it('classifies declared methods and encoded paths without accepting unknown subroutes', () => {
  expect(matchRoute('GET', '/api/library')).toEqual({
    area: 'libraryBrowse',
    name: 'listRecords',
  })
  expect(matchRoute('POST', '/api/library')).toEqual({
    area: 'libraryRecords',
    name: 'create',
  })
  expect(matchRoute('HEAD', '/api/library/storage')).toEqual({
    area: 'storageCleanup',
    name: 'status',
  })
  expect(matchRoute('PATCH', '/api/library/a%2Fb%3F%23')).toEqual({
    area: 'libraryRecords',
    name: 'update',
  })
  expect(matchRoute('POST', '/api/projects/film%2Fa/opened')).toEqual({
    area: 'projects',
    name: 'opened',
  })
  expect(
    matchRoute('PUT', '/supervisor/projects/film%2Fa/installation'),
  ).toEqual({
    area: 'home',
    name: 'setProjectInstallation',
  })
  expect(matchRoute('GET', '/packs/paint/static/icons/tool.svg')).toEqual({
    area: 'catalog',
    name: 'packStatic',
  })
  expect(matchRoute('PATCH', '/api/library')).toBeUndefined()
  expect(matchRoute('GET', '/api/library-not-a-route')).toBeUndefined()
  expect(matchRoute('POST', '/api/projects/film/unknown')).toBeUndefined()
})

it('uses the same encoded route URL and sends JSON bodies', async () => {
  const request = {
    params: { principalId: 'p/a?#' },
    query: { scope: 'a/b', note: 'two words' },
    body: { read: false },
  }
  const expected =
    'https://engine.example/nested/api/principals/p%2Fa%3F%23/permissions?scope=a%2Fb&note=two+words'
  expect(
    routeUrl(
      'https://engine.example/nested',
      'identity',
      'permissions',
      request,
    ),
  ).toBe(expected)
  const response = await callRoute(
    {
      baseUrl: 'https://engine.example/nested',
      fetchFn: async (url, init) => {
        expect(url).toBe(expected)
        expect(init?.method).toBe('PUT')
        expect(new Headers(init?.headers).get('Content-Type')).toBe(
          'application/json',
        )
        expect(JSON.parse(String(init?.body))).toEqual({ read: false })
        return new Response('{}')
      },
    },
    'identity',
    'permissions',
    request,
  )
  expect(await response.json()).toEqual({})
  expect(
    routeUrl('https://engine.example/nested', 'catalog', 'packStatic', {
      params: { packId: 'my/pack', path: 'assets/a b?#.png' },
    }),
  ).toBe(
    'https://engine.example/nested/packs/my%2Fpack/static/assets%2Fa%20b%3F%23.png',
  )
})

it('streams image documents unchanged and reads flattened ingest failures', async () => {
  const bytes = new Uint8Array([0, 255, 17, 128])
  const digest = `blake3:${'a'.repeat(64)}`
  const adopted = {
    digest,
    mediaType: IMAGE_DOCUMENT_MEDIA_TYPE,
    byteSize: 4,
    dependencies: [],
  }
  const signal = new AbortController().signal
  let reply = new Response(JSON.stringify(adopted), { status: 201 })
  const assets = new AssetsRoutes({
    baseUrl: 'https://engine.example/nested',
    fetchFn: async (url, init) => {
      expect(url).toBe(
        'https://engine.example/nested/api/assets/image-document?scope=project%2Fa+b',
      )
      expect(init?.method).toBe('POST')
      expect(init?.body).toBe(bytes)
      expect(init?.signal).toBe(signal)
      expect(new Headers(init?.headers).get('Content-Type')).toBe(
        IMAGE_DOCUMENT_MEDIA_TYPE,
      )
      expect(new Headers(init?.headers).get('X-Dinkster-Digest')).toBe(digest)
      return reply
    },
  })
  const upload = () =>
    assets.uploadImageDocument(bytes, {
      scope: 'project/a b',
      expectedDigest: digest,
      signal,
    })
  expect(await upload()).toEqual(adopted)
  reply = new Response(
    JSON.stringify({ ...adopted, digest: `blake3:${'b'.repeat(64)}` }),
  )
  await expect(upload()).rejects.toThrow()
  reply = new Response(
    JSON.stringify({
      error: 'asset-image-document-invalid-document',
      message: 'Invalid image document.',
    }),
    {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    },
  )
  await expect(upload()).rejects.toMatchObject({
    status: 400,
    code: 'asset-image-document-invalid-document',
    serverMessage: 'Invalid image document.',
  })
})

it('sends proof directly to loopback without credentials or redirects', async () => {
  const signal = new AbortController().signal
  const requests: RequestInit[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(url).toBe('http://127.0.0.1:54321/prove')
    expect(init).toMatchObject({
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      mode: 'cors',
      signal,
    })
    requests.push(init)
    return new Response(null, { status: 403 })
  })
  try {
    const proof = localUploadApi(54321).localUploadProof
    expect((await proof.prove('challenge', signal)).status).toBe(403)
    expect(requests[0]?.method).toBe('POST')
    expect(JSON.parse(String(requests[0]?.body))).toEqual({
      challenge: 'challenge',
    })
    expect(new Headers(requests[0]?.headers).get('Content-Type')).toBe(
      'application/json',
    )
    expect(requests).toHaveLength(1)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('keeps project-opened beacons alive and leaves unload refusals unread and silent', async () => {
  const failures: unknown[] = []
  const unsubscribe = subscribeRequestFailures((failure) =>
    failures.push(failure),
  )
  const outcomes: unknown[] = []
  const unsubscribeOutcomes = subscribeRequestOutcomes((outcome) =>
    outcomes.push(outcome),
  )
  const response = new Response('refused', { status: 503 })
  try {
    const projects = new ProjectsRoutes({
      baseUrl: 'https://engine.example/nested',
      fetchFn: async (url, init) => {
        expect(url).toBe(
          'https://engine.example/nested/api/projects/film%2Fa%3F%23/opened',
        )
        expect(init).toEqual({ method: 'POST', keepalive: true })
        return response
      },
    })
    expect(await projects.opened('film/a?#')).toBe(response)
    expect(response.bodyUsed).toBe(false)
    expect(failures).toEqual([])
    expect(outcomes).toEqual([])
  } finally {
    unsubscribe()
    unsubscribeOutcomes()
  }
})

it('returns expected statuses unread without reporting failures and rejects other errors', async () => {
  let status = 404
  const failures: (number | undefined)[] = []
  const unsubscribe = subscribeRequestFailures((failure) =>
    failures.push(failure.status),
  )
  const expectedStatuses = [400, 404, 410]
  const transport = {
    baseUrl: 'https://engine.example',
    fetchFn: requestFetch(async (_url, init) => {
      expect(init?.expectedStatuses).toEqual(expectedStatuses)
      return new Response(
        JSON.stringify({ error: 'denied', message: 'Access denied.' }),
        {
          status,
          headers: { 'Content-Type': 'application/json' },
        },
      )
    }),
  }
  try {
    for (status of expectedStatuses) {
      const response = await callRoute(transport, 'memory', 'status', {
        expectedStatuses,
      })
      expect(response.status).toBe(status)
      expect(response.bodyUsed).toBe(false)
    }
    expect(failures).toEqual([])
    status = 403
    await expect(
      callRoute(transport, 'memory', 'status', { expectedStatuses }),
    ).rejects.toMatchObject({
      name: 'RequestFailure',
      status: 403,
      code: 'denied',
      serverMessage: 'Access denied.',
    })
    expect(failures).toEqual([403])
  } finally {
    unsubscribe()
  }
})
