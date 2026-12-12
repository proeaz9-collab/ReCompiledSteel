// GitHub Pages serves static files without the isolation headers required by
// SharedArrayBuffer. Only intercept resources within this deployment's scope.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', event => {
  const request = event.request
  if (!request.url.startsWith(self.registration.scope) ||
      (request.cache === 'only-if-cached' && request.mode !== 'same-origin')) return

  event.respondWith((async () => {
    // Revalidate the entry page so a previously cached launcher can find new modules.
    const response = request.mode === 'navigate' ? await fetch(request, {cache:'no-cache'}) : await fetch(request)
    if (response.status === 0) return response
    const headers = new Headers(response.headers)
    headers.set('Cross-Origin-Opener-Policy', 'same-origin')
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp')
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  })())
})
