-- Shinext: esquema de reclutamiento (migración fuera de Firebase, fase 3,
-- 2026-12-15). Tabla NUEVA en la D1 shinext-operations; no toca
-- providers/leads/offers/accounts ni ninguna tabla existente.
--
-- Reemplaza la colección Firestore workerApplications con los mismos
-- campos que el código usa. Los documentos viven en R2 privado
-- (bucket shinext-files, binding FILES en dispatch/admin); aquí solo van
-- las referencias JSON {identity,address,studies} con clave no
-- adivinable, nombre, tipo y tamaño. Nunca se expone la clave en una URL
-- pública: el CRM descarga por endpoint protegido de shinext-admin.

CREATE TABLE IF NOT EXISTS worker_applications (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  zone TEXT NOT NULL,
  experience TEXT NOT NULL DEFAULT '',
  availability TEXT NOT NULL DEFAULT '',
  service_mode TEXT NOT NULL DEFAULT 'independent',
  has_own_supplies INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'received',
  documents_pending INTEGER NOT NULL DEFAULT 1,
  documents TEXT,
  review_notes TEXT NOT NULL DEFAULT '',
  lat REAL,
  lon REAL,
  account_id TEXT,
  approved_by TEXT,
  approved_at TEXT,
  reviewed_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_worker_applications_status
  ON worker_applications (status, created_at);
CREATE INDEX IF NOT EXISTS idx_worker_applications_email
  ON worker_applications (email);
