CREATE TABLE IF NOT EXISTS stock_entries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  entry_code TEXT NOT NULL,
  component_id TEXT NOT NULL,
  component_name TEXT NOT NULL,
  component_code TEXT NOT NULL DEFAULT '',
  component_category TEXT NOT NULL DEFAULT '',
  component_image_url TEXT NOT NULL DEFAULT '',
  entry_type TEXT NOT NULL,
  quantity_entered INTEGER NOT NULL,
  previous_stock INTEGER NOT NULL,
  updated_stock INTEGER NOT NULL,
  supplier_name TEXT NOT NULL DEFAULT '',
  purchase_order_id TEXT NOT NULL DEFAULT '',
  purchase_reference TEXT NOT NULL DEFAULT '',
  invoice_number TEXT NOT NULL DEFAULT '',
  purchase_date TEXT NOT NULL DEFAULT '',
  entered_by TEXT NOT NULL,
  entered_by_name TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  cabinet TEXT NOT NULL DEFAULT '',
  shelf TEXT NOT NULL DEFAULT '',
  remarks TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_stock_entries_tenant_created
ON stock_entries (tenant_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_stock_entries_tenant_type
ON stock_entries (tenant_id, entry_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_entries_tenant_comp
ON stock_entries (tenant_id, component_id, created_at DESC);
