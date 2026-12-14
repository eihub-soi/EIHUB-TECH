CREATE TABLE IF NOT EXISTS request_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  component_id TEXT NOT NULL,
  requested_qty INTEGER NOT NULL,
  approved_qty INTEGER NOT NULL DEFAULT 0,
  returned_qty INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  remarks TEXT DEFAULT '',
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (request_id, component_id)
);

CREATE TABLE IF NOT EXISTS return_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  return_code TEXT NOT NULL,
  original_request_id TEXT NOT NULL,
  original_request_code TEXT NOT NULL,
  student_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  condition TEXT DEFAULT '',
  student_remarks TEXT DEFAULT '',
  faculty_remarks TEXT DEFAULT '',
  reviewed_by TEXT,
  reviewed_at TEXT,
  submitted_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS return_request_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  return_request_id TEXT NOT NULL,
  request_item_id TEXT NOT NULL,
  component_id TEXT NOT NULL,
  return_qty INTEGER NOT NULL,
  approved_qty INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_request_items_tenant_req ON request_items(tenant_id, request_id);
CREATE INDEX IF NOT EXISTS idx_return_requests_tenant_orig ON return_requests(tenant_id, original_request_id);
CREATE INDEX IF NOT EXISTS idx_return_request_items_ret ON return_request_items(tenant_id, return_request_id);
