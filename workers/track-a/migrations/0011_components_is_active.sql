ALTER TABLE components ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_components_tenant_active
ON components (tenant_id, is_active, name);
