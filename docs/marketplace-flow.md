# Shinext — flujo del marketplace (verificado contra el código, 2026-11-30; flujo completado 2026-12-01)

> **2026-12-01 — huecos A, B y C cerrados y en vivo** (`shinext.pages.dev`,
> deploy Pages `dcb6a85b`; Workers dispatch/provider/admin redesplegados).
> D1 `shinext-operations` migrada (`providers.lat/lon`, `leads.lat/lon`,
> `leads.client_provider_decision`; respaldo en
> `backups/d1-shinext-operations-2026-12-01.sql`). Verificación E2E con
> fixtures temporales `test-provider-*` (creados y borrados; la D1 quedó en
> 0 providers / 0 leads / 0 offers, como estaba) y en navegador real a 390
> y 1440 px: 0 errores de consola, 0 respuestas fallidas, 0 overflow.
> Detalle de la prueba en `validation/live-proveedores-*.png`,
> `validation/live-seguimiento-decision-*.png` y el harness
> `~/.qa-render/shinext-marketplace-verify.mjs`.

Shinext es un **marketplace de proveedores de limpieza en Saltillo**, no una
empresa con empleados propios. El flujo confirmado por Julio es:

1. **El prestador crea su perfil** — registro + datos de servicio, zona,
   disponibilidad y tipo de servicio.
2. **Quien busca un servicio busca quién da servicios** — búsqueda / listado
   de proveedores.
3. **Asignación por distancia y disponibilidad** — matching.
4. **Quien busca acepta o descarta al prestador asignado** — con
   reasignación al siguiente candidato si descarta.

## Qué ya existe (verificado en el código)

| Paso | Estado | Dónde |
| --- | --- | --- |
| 1. Perfil del prestador | **Existe** | `trabaja/` (`worker-application.ts`): alta en Firestore `workerApplications` + documentos en Storage. `portal/` (`portal.ts`): `POST /profile` al Worker `shinext-provider` (displayName, zone, serviceMode `independent` 85% / `shinext_partner` 80%, serviceTypes) y `POST /availability` (rejilla día × mañana/tarde/noche). |
| 3. Matching | **Existe, parcial** | `cloudflare/shinext-dispatch.js` `rankCandidates()`: zona exacta +35, disponibilidad día/horario +25, tipo de servicio +25, modo de insumos +10, rating hasta +10, penalización por carga semanal. Crea hasta **3 ofertas** en D1; el primer prestador que acepta se queda el servicio (`shinext-provider.js` `respondOffer`: `UPDATE leads SET status='assigned', assigned_worker_uid=? WHERE status='pending'` y marca las demás ofertas `covered`). |
| 4. Aceptar/descartar (lado prestador) | **Existe** | Portal: ofertas con botones Aceptar / Rechazar (`POST /offers/:id/respond` o Function `respondToOffer`). |
| Seguimiento del cliente | **Existe** | `request-tracking.ts` + `shinext-dispatch.js` `/track/:token`: estado, prestador asignado (nombre + rating), confirmar servicio, pedir cambio de fecha, calificar al prestador (actualiza su rating agregado), repetir servicio (puede preferir al mismo prestador), pausar/reactivar recurrencia. |
| CRM / Operaciones | **Existe** | `crm/` + `shinext-admin.js`: listado de solicitudes, cambio de estado del ciclo de vida, recordatorios. |

## Huecos cerrados el 2026-12-01

### A. Distancia geográfica real — implementada
- D1: `providers.lat/lon` y `leads.lat/lon` (opcionales, NULL si no se
  comparten). Captura opcional con geolocalización del navegador en
  `/solicitar/` (ubicación del servicio), `/trabaja/` (registro del
  prestador, guardado en Firestore `workerApplications`) y en el portal
  (tarjeta "¿Dónde trabajas?", guardado en D1 vía `POST /profile`).
  Solo se aceptan coordenadas dentro de Coahuila y alrededores
  (lat 24.5–26.5, lon −102.5–−99.5); fuera de ahí se rechazan.
- `rankCandidates()` suma haversine: ≤5 km +25, ≤10 km +18, ≤15 km +12,
  ≤20 km +6, más allá 0. Sin coordenadas en alguno de los dos lados, el
  ranking cae al proxy de zona de antes (sin inventar nada).
- Verificado: con cliente en 25.43,−101.01, prestador A a 2.4 km quedó
  antes que B a 3.5 km en `GET /providers?lat&lon`.
- **Pendiente:** todos los prestadores reales siguen sin lat/lon (la D1
  estaba vacía; ningún perfil existente tiene coordenadas). Mientras no
  las registren en el portal, el matching usa zona. La zona escrita
  sigue sin normalizarse a catálogo cerrado (opción 1 del diseño
  original, no implementada).

### B. Búsqueda / listado público de proveedores — implementada
- `GET /providers` en `shinext-dispatch` (filtros `service`, `zone`,
  `lat`/`lon`, `limit`): solo perfiles activos y solo datos públicos
  (nombre, zona, tipos, rating, servicios realizados, distancia).
  Nunca teléfono ni correo.
- Página `/proveedores/` (`src/providers.ts` + `public/proveedores/`,
  en el sitemap y en el SHELL de la PWA, enlazada desde el nav y el pie
  del home): búsqueda por servicio y zona, botón "Usar mi ubicación"
  (ordena por distancia), y "Solicitar con este prestador" que abre
  `/solicitar/?provider=<uid>` como preferencia para el dispatch.
- Sin prestadores reales todavía: la página muestra el estado vacío
  honesto ("Aún no hay prestadores publicados…") sin inventar perfiles.

### C. Aceptar/descartar por el cliente, con reasignación — implementada
- `POST /track/:token/accept-provider`: registra la decisión y, si la
  solicitud seguía en `assigned`, pasa a `confirmed`.
- `POST /track/:token/decline-provider`: marca la oferta como
  `declined_client`, libera la asignación (lead a `pending`), re-evalúa
  candidatos (las ofertas `covered` vuelven a `pending` para que el
  siguiente prestador pueda aceptar) y responde `matched` +
  `needsOperations`. Sin candidatos: `matched: 0, needsOperations: true`
  ("Operaciones Shinext te contactará").
- Tarjeta en `/seguimiento/` con "Aceptar prestador" y "Descartar y
  buscar otro" (solo con prestador asignado y servicio no iniciado).
- Verificado E2E: A asignado → descartado → C reasignado (oferta
  `covered` → `pending`) → C aceptado por el cliente → descartado sin
  candidatos (`needsOperations: true`, `declined_count: 2`); clic real
  en "Aceptar prestador" en el navegador → `confirmed` / `accepted`.

## Hallazgos al implementar (2026-12-01)

- **CORS roto en Pages:** ningún Worker aceptaba el origen
  `https://shinext.pages.dev` (solo `shinext.site`), así que los fetch
  del navegador desde Pages se bloqueaban. Se añadió el origen a
  dispatch, provider y admin. Sin esto, `/proveedores/` no habría
  cargado en un navegador real (por curl sí se veía bien).
- **Bug latente en `shinext-provider.js`:** `getProfileSummary` estaba
  declarada dos veces (también en el repo original), lo que es error de
  sintaxis en módulo ESM y bloqueaba cualquier redespliegue del Worker.
  Se dejó una sola definición (con lat/lon) y una sola ruta `/me`.
- **Aceptación del prestador no probada E2E en navegador:** el endpoint
  `POST /offers/:id/respond` exige JWT de Firebase con rol worker y no
  hay credenciales de prueba; la aceptación se simuló actualizando D1
  al estado que produce `respondOffer`. El resto del ciclo (asignación,
  descarte, reasignación, aceptación del cliente) sí se probó en vivo.
- **Tests `npm test` preexistentes en rojo:** 30 pasan, 20 fallan con
  ENOENT por rutas pre-migración (`assets/js/*.js`, `brand/` en raíz,
  `crm/crm.js`, `portal/portal.js`, `manifest.webmanifest` en raíz).
  No es regresión de este cambio: esos archivos ya no existen desde la
  migración a TS. Queda pendiente actualizar los tests al layout actual.

## Qué cambió en esta migración (frontend TS + Pages)
- El frontend es TypeScript strict + Vite (MPA), mismo diseño PWA
  mobile-first, mismas rutas.
- El flujo central (cotizador → dispatch → seguimiento) corre sobre los
  Workers Cloudflare + D1 ya vivos y **no depende de Firebase**.
- Firebase (`firebase-client.ts` perezoso) solo alimenta: espejo de la
  solicitud, banners gestionados, media del blog, registro de prestador y
  auth de Portal/CRM. En Pages, sin configuración de Firebase, esas
  funciones se degradan con aviso en vez de romper la página; Portal y
  CRM muestran el error de configuración en el login.
- Configuración pendiente para activar Firebase en Pages (variables
  `VITE_FIREBASE_*` en el build, proyecto `shinex-e0c1f`): ver
  `docs/cloudflare-pages.md`.
