-- Migration: 005_add_multi_tenant_platform_tables
-- Target:      Local / Isolated SQLite & Future Cloudflare D1 (Phase A)
-- Description: Create platform-wide multi-tenant tables (tenants, tenant_domains,
--              tenant_settings, tenant_plans, tenant_usage_metrics, platform_admins,
--              platform_audit_logs, edge_nonces) and seed the default KGISL EI HUB tenant.

CREATE TABLE IF NOT EXISTS tenant_plans (
    id VARCHAR(64) PRIMARY KEY,
    name VARCHAR(128) NOT NULL,
    max_users INTEGER NOT NULL DEFAULT 500,
    max_components INTEGER NOT NULL DEFAULT 1000,
    max_emails_per_day INTEGER NOT NULL DEFAULT 500,
    max_storage_mb INTEGER NOT NULL DEFAULT 1024,
    custom_domain_allowed INTEGER NOT NULL DEFAULT 1,
    created_at VARCHAR(255) NOT NULL
);

CREATE TABLE IF NOT EXISTS tenants (
    id VARCHAR(64) PRIMARY KEY,
    slug VARCHAR(64) UNIQUE NOT NULL,
    name VARCHAR(255) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'active' CHECK (status IN ('provisioning', 'active', 'suspended', 'archived')),
    plan_id VARCHAR(64) NOT NULL DEFAULT 'starter',
    d1_database_id VARCHAR(128),
    archived_at VARCHAR(255),
    created_at VARCHAR(255) NOT NULL,
    updated_at VARCHAR(255) NOT NULL
);

CREATE TABLE IF NOT EXISTS tenant_domains (
    id VARCHAR(128) PRIMARY KEY,
    tenant_id VARCHAR(64) NOT NULL,
    hostname VARCHAR(255) UNIQUE NOT NULL,
    is_primary INTEGER NOT NULL DEFAULT 0,
    verification_token VARCHAR(128) NOT NULL,
    verified_at VARCHAR(255),
    ssl_status VARCHAR(32) NOT NULL DEFAULT 'pending',
    created_at VARCHAR(255) NOT NULL
);

CREATE TABLE IF NOT EXISTS tenant_settings (
    tenant_id VARCHAR(64) PRIMARY KEY,
    template_key VARCHAR(64) NOT NULL DEFAULT 'academic_lab',
    brand_name VARCHAR(255) NOT NULL DEFAULT 'EI HUB',
    logo_url VARCHAR(512),
    primary_color VARCHAR(32) DEFAULT '#0B1F4A',
    allowed_email_domains_json TEXT NOT NULL DEFAULT '[]',
    brevo_sender_name VARCHAR(255) DEFAULT 'EI HUB Support',
    brevo_reply_to VARCHAR(255),
    updated_at VARCHAR(255) NOT NULL
);

CREATE TABLE IF NOT EXISTS tenant_usage_metrics (
    tenant_id VARCHAR(64) NOT NULL,
    metric_date VARCHAR(32) NOT NULL,
    api_requests INTEGER NOT NULL DEFAULT 0,
    emails_sent INTEGER NOT NULL DEFAULT 0,
    storage_bytes INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (tenant_id, metric_date)
);

CREATE TABLE IF NOT EXISTS platform_admins (
    id VARCHAR(128) PRIMARY KEY,
    firebase_uid VARCHAR(255) UNIQUE NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at VARCHAR(255) NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_audit_logs (
    id VARCHAR(128) PRIMARY KEY,
    actor_uid VARCHAR(255) NOT NULL,
    action VARCHAR(128) NOT NULL,
    target_tenant_id VARCHAR(64),
    metadata_json TEXT,
    created_at VARCHAR(255) NOT NULL
);

CREATE TABLE IF NOT EXISTS edge_nonces (
    nonce VARCHAR(128) PRIMARY KEY,
    host VARCHAR(255) NOT NULL,
    expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_edge_nonces_expires_at ON edge_nonces(expires_at);
CREATE INDEX IF NOT EXISTS idx_tenant_domains_tenant_id ON tenant_domains(tenant_id);

INSERT OR IGNORE INTO tenant_plans (id, name, max_users, max_components, max_emails_per_day, max_storage_mb, custom_domain_allowed, created_at)
VALUES ('starter', 'Institution Starter', 2000, 5000, 1000, 2048, 1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

INSERT OR IGNORE INTO tenants (id, slug, name, status, plan_id, d1_database_id, created_at, updated_at)
VALUES ('tenant_kgisl_eihub', 'kgisl', 'KGISL Institute of Technology - EI HUB', 'active', 'starter', NULL, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

INSERT OR IGNORE INTO tenant_settings (tenant_id, template_key, brand_name, primary_color, allowed_email_domains_json, brevo_sender_name, updated_at)
VALUES ('tenant_kgisl_eihub', 'academic_lab', 'EI HUB TECH', '#0B1F4A', '["kgkite.ac.in", "kgisl.com"]', 'EI HUB Support', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

INSERT OR IGNORE INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, ssl_status, created_at)
VALUES ('dom_kgisl_prod', 'tenant_kgisl_eihub', 'testcase-ei.vercel.app', 1, 'verified-bootstrap', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'active', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

INSERT OR IGNORE INTO schema_migrations (version, applied_at)
VALUES ('005_add_multi_tenant_platform_tables', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
