const CACHE = 'shinext-shell-v32';
// v31: titulares con text-wrap balance (ninguna palabra corta huérfana).
// v29: upgrade de diseño general (escala, inset, navegación sin duplicados).
// v27: acceso con Google por GIS (botón oficial + ID token directo al
// Worker con nonce de un solo uso, sin secreto); logins nuevos.
// v24: limpieza final de la migración (fase 6): sin SDK ni restos de
// Firebase en el bundle; el backend completo vive en Cloudflare.
// v21: contenido gestionado en Cloudflare (migración fase 2): banners y
// videos del blog desde D1 vía dispatch, sin lecturas de Firestore.
// v20: acceso propio en Cloudflare (migración fuera de Firebase, fase 1):
// logins sin Google, página /restablecer/ nueva.
// v14: segunda pasada de diseño 2026-12-15 (hero editorial, Proceso navy,
// banners consolidados, pie compacto). v13: upgrade de diseño 2026-12-15 (hero con tarjetas flotantes, ritmo de
// secciones, banner distintivo, reveal) — los teléfonos descartan la shell v12.
// v12: rediseño (Archivo, sin amarillo, fotos en servicios y blog) — obliga a
// descartar la shell vieja que los teléfonos ya tenían guardada.
// v10: los bundles JS los genera Vite con hash y no van en la SHELL; se sirven por red.
const SHELL = ['/', '/solicitar/', '/solicitar/solicitar.css', '/proveedores/', '/proveedores/proveedores.css', '/blog/', '/privacidad/', '/blog/limpieza-profunda-vs-mantenimiento/', '/blog/checklist-limpieza-airbnb-saltillo/', '/blog/limpieza-de-oficinas-en-saltillo/', '/styles.css', '/styles-desktop.css', '/overrides.css', '/manifest.webmanifest', '/brand/shinext-logo.webp', '/brand/shinext-icon-192.png', '/images/hero-worker.webp'];
const SHELL_PATHS = new Set(SHELL);
const PRIVATE_PREFIXES = ['/crm/', '/portal/', '/__/', '/seguimiento/'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))),
    ),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (PRIVATE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) return;
  if (!SHELL_PATHS.has(url.pathname)) return;

  event.respondWith(
    caches.match(event.request).then((cached) =>
      cached ||
      fetch(event.request)
        .then((response) => {
          if (!response || response.status !== 200) return response;
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
          return response;
        })
        .catch(() => {
          if (event.request.mode === 'navigate') return caches.match('/');
          return undefined;
        }),
    ),
  );
});
