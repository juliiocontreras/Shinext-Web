-- Shinext: esquema de operación (migración fuera de Firebase, fase 4,
-- 2026-12-15). Tablas NUEVAS en la D1 shinext-operations + columnas
-- aditivas en leads; no se toca ninguna tabla/columna existente.
--
-- Reemplaza las colecciones Firestore serviceNotes, incidents, alerts,
-- supplyRequests, inventory, supplyChecklists y workerEarnings, ligadas
-- al modelo Cloudflare vivo (leads/offers/providers/accounts) en vez del
-- modelo heredado serviceRequests/serviceOffers/services. El servicio
-- asignado ES el lead: su etapa operativa (programado/en camino/iniciado/
-- incidencia/finalizado) vive en leads.service_stage y se sincroniza con
-- leads.status (assigned/confirmed/in_progress/completed), que es lo que
-- leen seguimiento, calificación y repetición en dispatch.
-- Las fotos de insumos viven en R2 privado (bucket shinext-files,
-- binding FILES); aquí solo va la referencia, nunca una URL pública.

CREATE TABLE IF NOT EXISTS service_notes (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  author_type TEXT NOT NULL DEFAULT 'worker',
  service_stage TEXT NOT NULL DEFAULT 'scheduled',
  text TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'worker',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_service_notes_lead
  ON service_notes (lead_id, created_at);

CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL,
  reporter_id TEXT NOT NULL,
  reporter_type TEXT NOT NULL DEFAULT 'worker',
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_incidents_status
  ON incidents (status, created_at);
CREATE INDEX IF NOT EXISTS idx_incidents_lead
  ON incidents (lead_id, created_at);

CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  priority TEXT NOT NULL DEFAULT 'high',
  lead_id TEXT,
  incident_id TEXT,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  read_at TEXT,
  read_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_alerts_status
  ON alerts (status, created_at);

CREATE TABLE IF NOT EXISTS supply_requests (
  id TEXT PRIMARY KEY,
  worker_uid TEXT NOT NULL,
  category TEXT NOT NULL,
  item TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'reported',
  photo_key TEXT,
  photo_name TEXT,
  photo_content_type TEXT,
  photo_size INTEGER,
  status_updated_by TEXT,
  delivered_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_supply_requests_worker
  ON supply_requests (worker_uid, created_at);
CREATE INDEX IF NOT EXISTS idx_supply_requests_status
  ON supply_requests (status, created_at);

CREATE TABLE IF NOT EXISTS inventory (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'cleaning_products',
  unit TEXT NOT NULL DEFAULT 'pz',
  stock REAL NOT NULL DEFAULT 0,
  minimum_stock REAL NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS supply_checklists (
  id TEXT PRIMARY KEY,
  service_type TEXT NOT NULL,
  title TEXT NOT NULL,
  items TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Una ganancia por servicio (id = lead_id, como el doc workerEarnings
-- original): cerrar dos veces devuelve la existente, nunca duplica.
CREATE TABLE IF NOT EXISTS worker_earnings (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL UNIQUE,
  worker_uid TEXT NOT NULL,
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'MXN',
  payment_status TEXT NOT NULL DEFAULT 'pending',
  generated_at TEXT NOT NULL,
  paid_at TEXT,
  payment_updated_by TEXT,
  closed_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_worker_earnings_worker
  ON worker_earnings (worker_uid, generated_at);
CREATE INDEX IF NOT EXISTS idx_worker_earnings_payment
  ON worker_earnings (payment_status, generated_at);

-- Etapa operativa del servicio asignado (columnas aditivas en leads).
ALTER TABLE leads ADD COLUMN service_stage TEXT;
ALTER TABLE leads ADD COLUMN stage_before_incident TEXT;
ALTER TABLE leads ADD COLUMN en_route_at TEXT;
ALTER TABLE leads ADD COLUMN started_at TEXT;
ALTER TABLE leads ADD COLUMN completed_at TEXT;
ALTER TABLE leads ADD COLUMN closed_at TEXT;
ALTER TABLE leads ADD COLUMN closed_by TEXT;
ALTER TABLE leads ADD COLUMN status_updated_by TEXT;
