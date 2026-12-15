-- Shinext: acceso con Google (OAuth directo, sin Firebase, 2026-12-15).
-- Aditivo sobre la D1 shinext-operations: la columna accounts.google_sub
-- ya existía desde schema-auth.sql; aquí va su índice único parcial y la
-- tabla de tokens efímeros del flujo OAuth:
--   kind='state'  nonce + code_verifier PKCE + return, un solo uso, 10 min.
--   kind='code'   código de un solo uso para entregar la sesión al sitio
--                 (el callback vive en workers.dev y los tokens propios
--                 nunca viajan en la URL; el frontend canjea este código
--                 por la sesión vía POST /auth/google/exchange), 2 min.
-- Ambos se guardan hasheados (SHA-256), como refresh/reset.

CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_google_sub
  ON accounts(google_sub) WHERE google_sub IS NOT NULL;

CREATE TABLE IF NOT EXISTS google_auth_tokens (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('state','code')),
  token_hash TEXT NOT NULL UNIQUE,
  account_id TEXT,
  code_verifier TEXT,
  return_path TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
