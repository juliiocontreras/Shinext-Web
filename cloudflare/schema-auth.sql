-- Shinext: esquema de acceso propio (migración fuera de Firebase, fase 1,
-- 2026-12-15). Tablas NUEVAS en la D1 shinext-operations; no toca
-- providers/leads/offers ni ninguna tabla existente.
--
-- Modelo: una sola tabla de cuentas para staff y prestadores (el rol
-- distingue), permisos por rol en código del Worker shinext-auth con
-- overrides grant/revoke por cuenta (reemplaza collaborators de
-- Firestore), refresh tokens rotativos hasheados y revocables, tokens
-- de fijar/restablecer contraseña de un solo uso hasheados, conteo de
-- intentos para rate-limit y bitácora de auditoría.

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  google_sub TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS permission_overrides (
  account_id TEXT NOT NULL,
  permission TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('grant', 'revoke')),
  PRIMARY KEY (account_id, permission)
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  replaced_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_account
  ON refresh_tokens (account_id);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL DEFAULT 'reset',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_password_reset_account
  ON password_reset_tokens (account_id);

CREATE TABLE IF NOT EXISTS auth_attempts (
  key TEXT PRIMARY KEY,
  window_start TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  actor_id TEXT,
  actor_role TEXT,
  target_type TEXT,
  target_id TEXT,
  metadata TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_log_created
  ON audit_log (created_at);
