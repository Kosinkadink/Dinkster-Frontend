import { expect, it } from 'vitest'
import { callRoute, routeUrl } from '../src/http-endpoint.js'
import { ProjectsRoutes } from '../src/routes/projects.js'
import {
  requestFetch,
  subscribeRequestFailures,
  subscribeRequestOutcomes,
} from '../src/request-failure.js'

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
