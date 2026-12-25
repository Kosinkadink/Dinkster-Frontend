import type { Route } from './fixtures.js'

/** Serve both the player's range probe and subsequent seeks from the same file. */
export function serveSavedVideo(route: Route, contentType: string, body: Buffer) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '')
  if (!range) return route.fulfill({ contentType, body })
  const start = Number(range[1])
  const end = Math.min(Number(range[2] || body.length - 1), body.length - 1)
  if (start > end) return route.fulfill({ status: 416, headers: { 'Content-Range': `bytes */${body.length}` } })
  return route.fulfill({ status: 206, contentType, body: body.subarray(start, end + 1),
    headers: { 'Content-Range': `bytes ${start}-${end}/${body.length}`, 'Accept-Ranges': 'bytes' } })
}
