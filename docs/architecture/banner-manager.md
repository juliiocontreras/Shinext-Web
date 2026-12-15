# Shinext Banner Manager — modelo en Cloudflare

Crear, programar y colocar campañas (banners) y videos del blog sin
editar el HTML público.

## Dónde vive

- Datos: D1 `shinext-operations`, tablas `banner_campaigns` y
  `media_embeds` (esquema en `cloudflare/schema-content.sql`).
- Lectura pública: `shinext-dispatch` — `GET /banners`
  (filtro `?placement=`) y `GET /media?slug=`. Solo registros activos,
  públicos y dentro de vigencia, ordenados por prioridad, sin campos
  internos. Cacheable.
- Edición: módulo Contenido del CRM contra `shinext-admin`
  (`/content/banners`, `/content/media`), protegido por el permiso
  `manage_content` del acceso propio. Cada cambio queda en auditoría.
- Frontend: la home lee `GET /banners` y conserva el fallback local
  (banda Guía+Alianzas) si no hay campañas o la lectura falla; los
  artículos leen `GET /media?slug=`.

## Reglas

- Placements vivos: `services`, `cta`, `blog` y `distributor`
  (`hero` se acepta en la API por compatibilidad pero la home ya no
  lo renderiza).
- Enlaces seguros: solo rutas internas (`/`, `#`) o `https`.
- Videos: YouTube se normaliza a `youtube-nocookie` y TikTok al
  reproductor oficial; URLs no oficiales se rechazan.
- Ninguna credencial administrativa llega al navegador: la edición
  exige sesión del CRM con permiso y se valida en servidor.
