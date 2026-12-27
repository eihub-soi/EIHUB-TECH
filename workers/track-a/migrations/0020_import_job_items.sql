-- Migration: 0020_import_job_items.sql
-- Stores individual component entries per bulk CSV/Excel/OCR import batch
-- so Import History can display one parent batch record and all child rows.

CREATE TABLE IF NOT EXISTS import_job_items (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  row_number INTEGER NOT NULL DEFAULT 1,
  component_id TEXT,
  component_name TEXT NOT NULL,
  category TEXT DEFAULT 'General',
  hsn_code TEXT DEFAULT '',
  quantity_added INTEGER NOT NULL DEFAULT 0,
  unit TEXT DEFAULT 'pcs',
  unit_cost REAL,
  previous_stock INTEGER NOT NULL DEFAULT 0,
  new_stock INTEGER NOT NULL DEFAULT 0,
  source_ref TEXT DEFAULT '',
  action_type TEXT DEFAULT 'created',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_import_job_items_job_id ON import_job_items (job_id);
