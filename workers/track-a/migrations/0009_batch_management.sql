-- 0009: Batch Management & Student Batch Integration
CREATE TABLE IF NOT EXISTS batches (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  start_year INTEGER NOT NULL,
  end_year INTEGER NOT NULL,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  department_id TEXT,
  department_name TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by TEXT,
  updated_by TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_batches_tenant_years_dept_unique
  ON batches (tenant_id, start_year, end_year, COALESCE(department_id, ''));

CREATE INDEX IF NOT EXISTS idx_batches_tenant_active
  ON batches (tenant_id, is_active, start_year DESC, end_year DESC);

ALTER TABLE profiles ADD COLUMN batch_id TEXT;
ALTER TABLE profiles ADD COLUMN batch_name TEXT;
