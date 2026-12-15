# Shinext en Cloudflare (Pages + Workers + D1 + R2)

## Despliegue actual

- Proyecto Pages: **`shinext`**; dominio en vivo **https://shinext.site**
  (y `www`), corte de dominio completado el 2026-12-01.
- Build: `npm run build` → `tsc -b && vite build` → `dist/` estático,
  sin variables de entorno de backend.
- Deploy: `wrangler pages deploy dist --project-name shinext`.

## Frontend

MPA Vite: cada ruta es un HTML real con su entry TS.

| Ruta | Entry TS |
| --- | --- |
| `/` y `/blog/*` | `src/app.ts`, `src/content-loader.ts` |
| `/solicitar/` | `src/service-request.ts` |
| `/proveedores/` | `src/providers.ts` |
| `/trabaja/` | `src/worker-application.ts` |
| `/seguimiento/` | `src/request-tracking.ts` |
| `/portal/` y `/portal/login` | `src/portal/portal.ts` |
| `/crm/` y `/crm/login` | `src/crm/crm.ts` + `src/crm/modules/*.ts` |
| `/restablecer/` | `src/auth/reset.ts` |

PWA: `public/manifest.webmanifest` (standalone, `#062d70`),
`public/sw.js` (shell cache-first; `/sw.js` se sirve con
`Cache-Control: no-store` vía `public/_headers`), iconos en
`public/brand/`. Al cambiar la lista `SHELL` hay que subir la versión
de `CACHE`.

## Backend (Workers + D1 + R2)

Cinco Workers en `*.juliiocontreras.workers.dev`, código en
`cloudflare/*.js`, todos con D1 `DB` = `shinext-operations`:

- `shinext-dispatch`: cotizador (`POST /quote`), solicitudes
  (`POST /leads`), seguimiento (`/track/:token`, aceptar/descartar
  prestador, rating, repetir, recurrencia), listado público
  (`GET /providers`), contenido gestionado público (`GET /banners`,
  `GET /media`) y registro de prestadores (`POST /applications`,
  documentos a R2).
- `shinext-provider`: perfil, disponibilidad, ofertas y operación del
  prestador (notas, incidentes, insumos, ganancias).
- `shinext-admin`: CRM — operaciones, reclutamiento (lista, documentos
  desde R2, aprobar/rechazar), contenido (banners/media), contabilidad,
  compras y ventas. Permisos validados en servidor.
- `shinext-auth`: acceso propio correo/contraseña (PBKDF2, JWT corto +
  refresh revocable, recuperación y bienvenida por Resend, alta de
  personal sin consola). Admin y provider verifican el JWT propio.
- `shinext-reminders`: recordatorios; sin trigger de cron por ahora
  (límite del plan gratuito de Cloudflare).

Documentos de prestadores en R2 privado (binding `FILES`), servidos
solo por endpoint protegido del CRM. Esquemas D1 en
`cloudflare/schema-*.sql` (auth, contenido, reclutamiento, operación).

Despliegue de Workers: `wrangler deploy` con un `wrangler.toml`
temporal por Worker (binding D1 `DB`; `FILES` donde aplique).
Secretos de Worker en Cloudflare, nunca en el repo.

## Migración fuera de Firebase (completa, 2026-12-15)

El backend vivió antes en Firebase (Auth, Firestore, Functions nunca
desplegadas en plan Spark). La migración por fases dejó todo en
Cloudflare: acceso propio, contenido, reclutamiento con aprobación,
operación del portal/CRM y limpieza final del código (sin SDK ni
variables `VITE_FIREBASE_*` en el build). Los comentarios del código
que mencionan Firebase son solo procedencia histórica de cada fase.

## Reglas globales aplicadas

- Sin emojis como iconografía; iconos SVG de línea. Sin letras ni
  caracteres de texto como iconos.
- Sin barras de desplazamiento visibles en ningún proyecto.
- Sin títulos ni texto en azul; tinta sobre fondo claro, azules de
  marca como acento. Amarillo no es identidad de marca.
