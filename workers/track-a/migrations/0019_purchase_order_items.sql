-- Migration 0019: Store individual line items for multi-item purchase orders
CREATE TABLE IF NOT EXISTS purchase_order_items (
  id TEXT PRIMARY KEY,
  purchase_order_id TEXT NOT NULL,
  po_number TEXT NOT NULL,
  line_index INTEGER NOT NULL DEFAULT 1,
  component_id TEXT,
  component_name TEXT NOT NULL,
  component_category TEXT DEFAULT 'General',
  hsn_code TEXT DEFAULT '',
  quantity INTEGER NOT NULL DEFAULT 1,
  unit TEXT DEFAULT 'pcs',
  unit_cost REAL NOT NULL DEFAULT 0,
  discount REAL DEFAULT 0,
  tax_rate REAL DEFAULT 0,
  gst_amount REAL DEFAULT 0,
  total_cost REAL NOT NULL DEFAULT 0,
  location TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_po_items_po_id ON purchase_order_items (purchase_order_id);
CREATE INDEX IF NOT EXISTS idx_po_items_po_num ON purchase_order_items (po_number);
