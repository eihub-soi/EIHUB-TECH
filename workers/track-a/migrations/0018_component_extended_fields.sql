-- 0018_component_extended_fields.sql
-- Adds extended technical, pricing, supplier, storage, QR/barcode, and audit fields to components
-- and introduces stock_transactions as an immutable ledger for all stock balance changes.

ALTER TABLE components ADD COLUMN sku TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN manufacturer TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN model_number TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN part_number TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN technical_specs TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN datasheet_url TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN min_stock INTEGER NOT NULL DEFAULT 5;
ALTER TABLE components ADD COLUMN max_stock INTEGER NOT NULL DEFAULT 0;
ALTER TABLE components ADD COLUMN reorder_level INTEGER NOT NULL DEFAULT 5;
ALTER TABLE components ADD COLUMN unit_cost REAL NOT NULL DEFAULT 0;
ALTER TABLE components ADD COLUMN stock_condition TEXT DEFAULT 'New';
ALTER TABLE components ADD COLUMN supplier_name TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN supplier_contact TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN purchase_date TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN po_number TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN invoice_number TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN warranty_period TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN building TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN department TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN room_number TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN cabinet TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN shelf TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN storage_position TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN qr_code TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN barcode TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN created_by TEXT DEFAULT '';
ALTER TABLE components ADD COLUMN updated_by TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_components_sku_lower ON components(LOWER(sku));

CREATE TABLE IF NOT EXISTS stock_transactions (
  id TEXT PRIMARY KEY,
  component_id TEXT NOT NULL,
  transaction_type TEXT NOT NULL,
  quantity_delta INTEGER NOT NULL,
  balance_before INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  unit_cost REAL NOT NULL DEFAULT 0,
  reference_type TEXT DEFAULT '',
  reference_id TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  actor_id TEXT NOT NULL,
  actor_name TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_stock_tx_component ON stock_transactions(component_id, created_at DESC);
