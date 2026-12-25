// Only the requesting document can resolve its video handles. The worker holds
// neither engine URLs nor credentials, even across a worker restart.
self.addEventListener('activate', (event) =>
  event.waitUntil(self.clients.claim()),
)
self.addEventListener('fetch', (event) => {
  const { request, clientId } = event
  const url = new URL(request.url)
  if (
    url.origin !== self.location.origin ||
    !url.pathname.startsWith('/.dinkster-video/')
  )
    return
  if (
    !clientId ||
    request.destination !== 'video' ||
    request.method !== 'GET'
  ) {
    event.respondWith(Response.error())
    return
  }
  event.respondWith(
    self.clients.get(clientId).then((client) => {
      if (!client) return Response.error()
      return new Promise((resolve) => {
        const { port1, port2 } = new MessageChannel()
        const cancel = () => {
          port1.postMessage('cancel')
          finish(Response.error())
        }
        const timer = setTimeout(cancel, 120000)
        const finish = (response) => {
          clearTimeout(timer)
          request.signal.removeEventListener('abort', cancel)
          port1.close()
          resolve(response)
        }
        // A network error makes native players retry revoked seeks.
        port1.onmessage = ({ data }) =>
          finish(
            data
              ? new Response(data.body, data)
              : new Response(null, { status: 410 }),
          )
        request.signal.addEventListener('abort', cancel, { once: true })
        client.postMessage(
          { video: request.url, range: request.headers.get('Range') },
          [port2],
        )
        if (request.signal.aborted) cancel()
      })
    }),
  )
})
