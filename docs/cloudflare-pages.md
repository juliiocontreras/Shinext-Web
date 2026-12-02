# Shinext en Cloudflare Pages (TypeScript + Vite)

## Despliegue actual (staging)

- Proyecto Pages: **`shinext`** (creado 2026-11-30, sin dominio custom).
- URL viva: **https://shinext.pages.dev**
- Build: `npm run build` → `tsc -b && vite build` → `dist/` estático.
- Deploy: `wrangler pages deploy dist --project-name shinext` (con el
  surrogate de `custom.cloudflare`; nunca pegar el token en chat/logs).
- `shinext.site` **NO** se tocó: sigue en GoDaddy sirviendo el Website
  Builder. El corte de dominio es decisión pendiente de Julio.

## Qué es

Marketplace de proveedores de limpieza en Saltillo (ver
`docs/marketplace-flow.md` para el flujo completo y sus huecos). El
frontend es una MPA Vite: cada ruta es un HTML real con su entry TS.

| Ruta | Entry TS |
| --- | --- |
| `/` y `/blog/*` | `src/app.ts`, `src/content-loader.ts` |
| `/solicitar/` | `src/service-request.ts` |
| `/proveedores/` | `src/providers.ts` |
| `/trabaja/` | `src/worker-application.ts` |
| `/seguimiento/` | `src/request-tracking.ts` |
| `/portal/` y `/portal/login.html` | `src/portal/portal.ts` |
| `/crm/` y `/crm/login.html` | `src/crm/crm.ts` + `src/crm/modules/*.ts` |

## Flujo marketplace (completo desde 2026-12-01)

Ver `docs/marketplace-flow.md`. Resumen: `/proveedores/` +
`GET /providers` (listado público), distancia real por haversine con
lat/lon opcionales en D1 (`providers.lat/lon`, `leads.lat/lon`,
`leads.client_provider_decision`; respaldo D1 en
`backups/d1-shinext-operations-2026-12-01.sql`), y aceptar/descartar del
cliente en `/seguimiento/` (`POST /track/:token/accept-provider` y
`/decline-provider` con reasignación; `needsOperations` si no hay
candidatos). CORS de los Workers incluye `https://shinext.pages.dev`
(antes solo `shinext.site`: los fetch del navegador se bloqueaban).

Despliegue de Workers (no forma parte de Pages): `wrangler deploy` con
un `wrangler.toml` temporal en `/tmp/shinext-worker-deploy/` (uno por
Worker: dispatch, provider, admin), binding D1 `DB` =
`shinext-operations` (`f3a9899b-440a-4668-b470-27e6c7693476`), vía
`~/workspace/cf-tools/run-wrangler.py`. El código fuente vive en
`cloudflare/*.js`.

PWA: `public/manifest.webmanifest` (standalone, `#062d70`),
`public/sw.js` (CACHE `shinext-shell-v10`; los bundles Vite con hash no
van en la SHELL), iconos en `public/brand/`.

## Backend (no tocado por esta migración)

Workers vivos en la cuenta de Julio, todos con D1 `DB`
(`f3a9899b-440a-4668-b470-27e6c7693476`):

- `shinext-dispatch` — cotizador (`POST /quote`), crear solicitud
  (`POST /leads`), seguimiento (`GET /track/:token`, rating, repetir,
  confirmar, recurrencia). `/health` 200.
- `shinext-provider` — perfil (`POST /profile`), disponibilidad
  (`POST /availability`), ofertas (`GET /offers`,
  `POST /offers/:id/respond`). `/health` 200.
- `shinext-admin` — CRM (`GET /leads`, `POST /leads/:id/status`).
  `/health` 200.
- `shinext-reminders` — recordatorios; **sin endpoint `/health`** (404
  en `/health`, es un Worker de cron, no HTTP de salud).

El código fuente de los Workers vive en `cloudflare/*.js` (referencia;
el deploy de Workers no forma parte de Pages).

## Firebase en Pages: degradado, no roto

`src/lib/firebase-client.ts` inicializa Firebase de forma perezosa
(`getFirebase()`). El endpoint `/__/firebase/init.json` **solo existe en
Firebase Hosting**, así que en Pages la carga de configuración falla y:

- La web pública, el cotizador, el dispatch y el seguimiento **funcionan
  sin Firebase** (Workers + D1).
- El espejo de la solicitud a Firestore, los banners gestionados y la
  media del blog son best-effort (fallback local si Firebase no está).
- El registro de prestador (`/trabaja/`) guarda el perfil sin documentos
  cuando Storage no está disponible (comportamiento original en Spark).
- **Portal y CRM requieren Firebase Auth**: sin configuración muestran el
  error legible en el login en vez de una pantalla en blanco.

### Activar Firebase en Pages (pendiente, decisión de Julio)

Opción A (recomendada): definir en el build de Pages las variables
públicas del proyecto `shinex-e0c1f`:

- `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`,
  `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`,
  `VITE_FIREBASE_APP_ID`

La apiKey web de Firebase es pública por diseño; **nunca** van en el
frontend la llave de servicio (`FIREBASE_SERVICE_ACCOUNT_JSON`) ni otros
secretos. Opción B: servir `/__/firebase/init.json` desde un Worker.

También falta en Firebase (según README original): cuenta de servicio
para el deploy, Firestore/Storage/Auth en Blaze si se quieren Functions
y Storage en producción (hoy el proyecto está en Spark).

## Reglas globales aplicadas

- Sin emojis como iconografía; sin letras/caracteres como iconos
  (glyphs `⌂ ▦ ▤ ▰ ● ⋮ → ★ ✓ $ + ! ◷ ⌖ ↻ ◈ ◉ ⌁ ◇ ☰` en HTML y TS
  reemplazados por SVG de línea o texto plano).
- Sin barras de desplazamiento visibles: regla global en todos los CSS
  (`scrollbar-width:none` + `::-webkit-scrollbar{display:none}`), con
  fade en el carrusel de servicios en móvil.
- Sin rediseño: mismo HTML/CSS, mismas rutas, mismos textos.

## Pendiente (decisiones de Julio)

1. **Push a main** (`juliiocontreras/Shinext-Web`): la migración vive
   solo en `~/workspace/shinext-cloudflare/`; el fix de CI de 2026-11-08
   (tests + `package-lock.json`) sigue sin pushear en
   `~/workspace/shinext-diag` y está preservado en esta copia.
2. **Corte de dominio**: apuntar `shinext.site` (hoy GoDaddy) a Pages.
3. **Firebase en Pages** (variables `VITE_FIREBASE_*`, ver arriba).
4. **Huecos del flujo marketplace** (ver `docs/marketplace-flow.md`):
   distancia real (lat/lon) vs proxy de zona; búsqueda/listado público
   de proveedores; aceptar/descartar prestador por el cliente con
   reasignación.
