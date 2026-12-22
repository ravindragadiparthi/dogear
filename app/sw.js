// Dogear service worker. scripts/build.mjs fills in the two constants below.
// Every URL is resolved against the registration scope, so any subpath works.
const VERSION = '__VERSION__';
const PRECACHE = __PRECACHE__;

const SCOPE = self.registration.scope;
// Several copies can share an origin (e.g. GitHub Pages project sites), so cache
// names carry the scope path and one copy never deletes another's.
const PREFIX = `dogear:${new URL(SCOPE).pathname}:`;
const CACHE = PREFIX + VERSION;
const INDEX = new URL('index.html', SCOPE).href;
const URLS = PRECACHE.map(({ url }) => new URL(url, SCOPE).href);
const KNOWN = new Set(URLS);
const PARALLEL = 8;

// A response that followed a redirect may not answer a navigation; copy it.
async function unredirected(response) {
  if (!response.redirected) return response;
  const { status, statusText, headers } = response;
  return new Response(await response.blob(), { status, statusText, headers });
}

async function precache() {
  const cache = await caches.open(CACHE);
  const queue = [...URLS];
  let failed = false;
  const worker = async () => {
    while (queue.length && !failed) {
      const url = queue.shift();
      try {
        const response = await fetch(url, { cache: 'reload' });
        if (!response.ok) throw new Error(`${response.status} for ${url}`);
        await cache.put(url, await unredirected(response));
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: PARALLEL }, worker));
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) {
    await caches.delete(CACHE);
    throw failure.reason;
  }
}

// No skipWaiting here: an update must not swap code under someone mid-read.
self.addEventListener('install', (event) => event.waitUntil(precache()));

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter((name) => name.startsWith(PREFIX) && name !== CACHE)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  url.search = '';
  url.hash = '';

  let key;
  if (request.mode === 'navigate') {
    if (!url.href.startsWith(SCOPE)) return;
    key = INDEX;
  } else {
    key = url.href === SCOPE ? INDEX : url.href;
    if (!KNOWN.has(key)) return;
  }

  event.respondWith((async () => {
    // Only this version's cache: a waiting update has its own.
    const cache = await caches.open(CACHE);
    return (await cache.match(key, { ignoreVary: true })) ?? fetch(request);
  })());
});
