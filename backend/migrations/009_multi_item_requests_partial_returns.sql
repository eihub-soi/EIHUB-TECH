-- Migration: 009_multi_item_requests_partial_returns
-- Target:      Cloudflare D1 / Local SQLite
-- Description: Add relational tables for multi-component borrow requests (request_items)
--              and component-wise partial return tracking (return_requests, return_request_items)
--              linked to parent requests(id) & request_code without modifying existing data.

CREATE TABLE IF NOT EXISTS request_items (
    id VARCHAR(255) PRIMARY KEY,
    tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub',
    request_id VARCHAR(255) NOT NULL,
    component_id VARCHAR(255) NOT NULL,
    requested_qty INTEGER NOT NULL,
    approved_qty INTEGER NOT NULL DEFAULT 0,
    returned_qty INTEGER NOT NULL DEFAULT 0,
    status VARCHAR(64) NOT NULL DEFAULT 'pending',
    remarks TEXT DEFAULT '',
    reviewed_by VARCHAR(255),
    reviewed_at VARCHAR(255),
    created_at VARCHAR(255) NOT NULL,
    updated_at VARCHAR(255) NOT NULL,
    UNIQUE (request_id, component_id),
    FOREIGN KEY (request_id) REFERENCES requests(id),
    FOREIGN KEY (component_id) REFERENCES components(id)
);

CREATE TABLE IF NOT EXISTS return_requests (
    id VARCHAR(255) PRIMARY KEY,
    tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub',
    return_code VARCHAR(64) NOT NULL,
    original_request_id VARCHAR(255) NOT NULL,
    original_request_code VARCHAR(255) NOT NULL,
    student_id VARCHAR(255) NOT NULL,
    status VARCHAR(64) NOT NULL DEFAULT 'pending',
    condition TEXT DEFAULT '',
    student_remarks TEXT DEFAULT '',
    faculty_remarks TEXT DEFAULT '',
    reviewed_by VARCHAR(255),
    reviewed_at VARCHAR(255),
    submitted_at VARCHAR(255) NOT NULL,
    created_at VARCHAR(255) NOT NULL,
    updated_at VARCHAR(255) NOT NULL,
    FOREIGN KEY (original_request_id) REFERENCES requests(id)
);

CREATE TABLE IF NOT EXISTS return_request_items (
    id VARCHAR(255) PRIMARY KEY,
    tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub',
    return_request_id VARCHAR(255) NOT NULL,
    request_item_id VARCHAR(255) NOT NULL,
    component_id VARCHAR(255) NOT NULL,
    return_qty INTEGER NOT NULL,
    approved_qty INTEGER NOT NULL DEFAULT 0,
    created_at VARCHAR(255) NOT NULL,
    FOREIGN KEY (return_request_id) REFERENCES return_requests(id),
    FOREIGN KEY (request_item_id) REFERENCES request_items(id),
    FOREIGN KEY (component_id) REFERENCES components(id)
);

CREATE INDEX IF NOT EXISTS idx_request_items_tenant_req ON request_items(tenant_id, request_id);
CREATE INDEX IF NOT EXISTS idx_request_items_comp ON request_items(tenant_id, component_id);
CREATE INDEX IF NOT EXISTS idx_return_requests_tenant_orig ON return_requests(tenant_id, original_request_id);
CREATE INDEX IF NOT EXISTS idx_return_requests_tenant_status ON return_requests(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_return_request_items_ret ON return_request_items(tenant_id, return_request_id);

INSERT OR IGNORE INTO schema_migrations (version, applied_at)
VALUES ('009_multi_item_requests_partial_returns', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
