// Uso offline. Também acrescenta os cabeçalhos de isolamento, que liberam
// várias threads para a IA quando não há WebGPU (o GitHub Pages não os envia).
const SHELL = 'revelar-app';
const HEAVY = 'revelar-ia-1'; // troque o número ao atualizar vendor/ ou models/
const FILES = ['./', 'app.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png',
  ...['app', 'camera', 'denoise', 'detect', 'edges', 'engine', 'geometry', 'overlay', 'prompt', 'upscale', 'worker'].map((f) => `js/${f}.js`)];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)));
});
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('revelar-') && k !== SHELL && k !== HEAVY) await caches.delete(k);
  await self.clients.claim();
})()));

const isolate = (res) => {
  if (!res || res.status === 0 || res.redirected) return res;
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};

async function heavy(req) {
  const cache = await caches.open(HEAVY);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.status === 200) cache.put(req, res.clone()).catch(() => {});
  return res;
}
async function shell(req) {
  const cache = await caches.open(SHELL);
  try {
    // sempre confere com o servidor, para não abrir versão antiga
    const res = await fetch(req.url, { cache: 'no-cache' });
    if (res.status === 200) cache.put(req, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    throw err;
  }
}
self.addEventListener('fetch', (e) => {
  const { request: r } = e, url = new URL(r.url);
  if (r.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((/\/(vendor|models)\//.test(url.pathname) ? heavy(r) : shell(r)).then(isolate));
});
