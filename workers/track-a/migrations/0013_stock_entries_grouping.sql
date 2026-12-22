ALTER TABLE stock_entries ADD COLUMN transaction_id TEXT NOT NULL DEFAULT '';
ALTER TABLE stock_entries ADD COLUMN entered_by_role TEXT NOT NULL DEFAULT '';
ALTER TABLE stock_entries ADD COLUMN import_filename TEXT NOT NULL DEFAULT '';
ALTER TABLE stock_entries ADD COLUMN unit_cost REAL NOT NULL DEFAULT 0;
ALTER TABLE stock_entries ADD COLUMN total_cost REAL NOT NULL DEFAULT 0;
ALTER TABLE stock_entries ADD COLUMN item_status TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_stock_entries_tenant_tx
ON stock_entries (tenant_id, transaction_id, created_at DESC);
