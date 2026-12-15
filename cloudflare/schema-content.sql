-- Shinext: esquema de contenido gestionado (migración fuera de Firebase,
-- fase 2, 2026-12-15). Tablas NUEVAS en la D1 shinext-operations; no toca
-- providers/leads/offers/accounts ni ninguna tabla existente.
--
-- Reemplaza las colecciones Firestore bannerCampaigns y mediaEmbeds con
-- los mismos campos que el código usa. Lectura pública (activos, públicos
-- y dentro de vigencia) desde shinext-dispatch; CRUD con permiso
-- manage_content desde shinext-admin. Arranca vacío: la home conserva su
-- fallback local de banners mientras no haya campañas.

CREATE TABLE IF NOT EXISTS banner_campaigns (
  id TEXT PRIMARY KEY,
  placement TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'promotion',
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  cta TEXT NOT NULL,
  href TEXT NOT NULL,
  image TEXT,
  audience TEXT NOT NULL DEFAULT 'both',
  device TEXT NOT NULL DEFAULT 'all',
  priority INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  public INTEGER NOT NULL DEFAULT 1,
  start_at TEXT,
  end_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_banner_campaigns_public
  ON banner_campaigns (placement, active, public);

CREATE TABLE IF NOT EXISTS media_embeds (
  id TEXT PRIMARY KEY,
  article_slug TEXT NOT NULL,
  provider TEXT NOT NULL,
  media_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  canonical_url TEXT NOT NULL,
  embed_url TEXT NOT NULL,
  thumbnail_url TEXT,
  published_at TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  public INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_embeds_public
  ON media_embeds (article_slug, active, public);
