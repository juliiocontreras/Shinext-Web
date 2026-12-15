# Shinext Web

Sitio oficial y plataforma operativa de Shinext para Saltillo, Coahuila:
marketplace de proveedores de limpieza (Saltillo, Ramos Arizpe y Arteaga).

## Arquitectura (Cloudflare, desde la migración de diciembre de 2026)

GitHub es la fuente de verdad. Todo corre en Cloudflare; ya no hay
dependencia de Firebase (migración completa el 2026-12-15).

- **Cloudflare Pages** (proyecto `shinext`): web pública, blog/PWA,
  Portal del prestador y CRM en https://shinext.site. Frontend
  TypeScript strict + Vite (MPA: cada ruta es un HTML real con su
  entry TS). Build: `npm run build` → `dist/`, sin variables de
  entorno de backend.
- **Workers** (`cloudflare/*.js`, en `*.juliiocontreras.workers.dev`):
  - `shinext-dispatch`: cotizador, solicitudes, seguimiento del
    cliente, listado público de prestadores, contenido gestionado
    público y registro de prestadores.
  - `shinext-provider`: perfil, disponibilidad, ofertas y operación
    del prestador en el portal.
  - `shinext-admin`: CRM (operaciones, reclutamiento con aprobación,
    contenido, contabilidad, compras y ventas).
  - `shinext-auth`: acceso propio (correo/contraseña, sesiones,
    recuperación por correo vía Resend). Roles y permisos se resuelven
    en servidor.
  - `shinext-reminders`: recordatorios (cron; actualmente sin trigger
    por el límite de crons del plan gratuito).
- **D1 `shinext-operations`**: datos operativos (solicitudes,
  prestadores, ofertas, cuentas, contenido, reclutamiento, operación).
  Esquemas en `cloudflare/schema-*.sql`.
- **R2 privado** (binding `FILES`): documentos de los prestadores
  (identificación, domicilio, estudios). Nunca públicos: el CRM los
  sirve por endpoint protegido.

## Desarrollo local

Requisitos: Node.js 20+.

```bash
npm install
npm run dev     # Vite
npm test        # suite UI + SEO (node --test)
npm run build   # tsc -b && vite build → dist/
```

El frontend habla con los Workers de producción; no hay emuladores ni
configuración de backend que versionar. Los secretos (firma de sesión,
Resend, bootstrap) viven como secretos de Worker en Cloudflare, nunca
en el repositorio ni en el frontend.

## Marca, PWA y SEO

- `public/brand/shinext-logo.webp` es el wordmark en uso;
  `shinext-icon-192.png`, `shinext-icon-512.png`,
  `shinext-icon-maskable-512.png` y `apple-touch-icon-180.png` son los
  iconos instalables. `shinext-og.png` (1200×630) es la imagen de
  Open Graph/Twitter.
- Rutas públicas indexables: `/`, `/trabaja/`, `/blog/` y los tres
  artículos. `sitemap.xml` y `robots.txt` los declaran con URLs
  absolutas; `/crm/` y `/portal/` quedan `noindex` y fuera del sitemap.
- Al cambiar cualquier archivo de la lista `SHELL` de `public/sw.js`
  hay que subir la versión de `CACHE`.

## Seguridad

- Acceso con correo y contraseña (PBKDF2), sesiones cortas con
  refresh revocable y recuperación por correo con token de un solo uso.
- Los permisos del CRM/portal se validan en los Workers en cada
  petición; el frontend nunca decide autorización.
- No se guardan secretos, llaves administrativas ni documentos de
  prestadores dentro del repositorio.

## Despliegue

- Pages: `wrangler pages deploy dist --project-name shinext`.
- Workers: `wrangler deploy` con un `wrangler.toml` temporal por
  Worker (binding D1 `DB` = `shinext-operations`; `FILES` en los que
  sirven documentos). El código fuente vive en `cloudflare/*.js`.

Detalle del flujo del marketplace: `docs/marketplace-flow.md`.
Detalle de Pages y Workers: `docs/cloudflare-pages.md`.
