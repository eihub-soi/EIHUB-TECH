-- Migration: 008_add_phase_b_website_storage_roles
-- Target:      Local / Isolated SQLite & Future Cloudflare D1 (Phase B+)
-- Description: Add tenant website provisioning tables, custom roles/permissions,
--              tenant-scoped file storage metadata, email logs, platform settings,
--              and tenant support notes while preserving all existing data.

ALTER TABLE tenants ADD COLUMN support_notes TEXT DEFAULT '';

CREATE TABLE IF NOT EXISTS tenant_websites (
    tenant_id VARCHAR(64) PRIMARY KEY,
    template_key VARCHAR(64) NOT NULL DEFAULT 'academic_lab',
    status VARCHAR(32) NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'suspended')),
    site_title VARCHAR(255) NOT NULL DEFAULT 'EI HUB TECH',
    tagline VARCHAR(512) NOT NULL DEFAULT '',
    hero_title VARCHAR(255) NOT NULL DEFAULT '',
    hero_subtitle TEXT NOT NULL DEFAULT '',
    secondary_color VARCHAR(32) NOT NULL DEFAULT '#1E40AF',
    accent_color VARCHAR(32) NOT NULL DEFAULT '#0EA5E9',
    navigation_json TEXT NOT NULL DEFAULT '[]',
    sections_json TEXT NOT NULL DEFAULT '[]',
    contact_json TEXT NOT NULL DEFAULT '{}',
    footer_json TEXT NOT NULL DEFAULT '{}',
    published_at VARCHAR(255),
    updated_at VARCHAR(255) NOT NULL
);

CREATE TABLE IF NOT EXISTS tenant_roles (
    id VARCHAR(128) PRIMARY KEY,
    tenant_id VARCHAR(64) NOT NULL,
    role_key VARCHAR(64) NOT NULL,
    display_name VARCHAR(128) NOT NULL,
    permissions_json TEXT NOT NULL DEFAULT '[]',
    is_system INTEGER NOT NULL DEFAULT 0,
    created_at VARCHAR(255) NOT NULL,
    updated_at VARCHAR(255) NOT NULL,
    UNIQUE (tenant_id, role_key)
);

CREATE TABLE IF NOT EXISTS tenant_files (
    id VARCHAR(128) PRIMARY KEY,
    tenant_id VARCHAR(64) NOT NULL,
    uploaded_by_uid VARCHAR(255) NOT NULL,
    original_filename VARCHAR(255) NOT NULL,
    stored_filename VARCHAR(255) NOT NULL,
    storage_path VARCHAR(512) NOT NULL,
    mime_type VARCHAR(128) NOT NULL,
    size_bytes INTEGER NOT NULL,
    purpose VARCHAR(64) NOT NULL DEFAULT 'general',
    created_at VARCHAR(255) NOT NULL
);

CREATE TABLE IF NOT EXISTS email_logs (
    id VARCHAR(128) PRIMARY KEY,
    tenant_id VARCHAR(64) NOT NULL,
    recipient_email VARCHAR(255) NOT NULL,
    subject VARCHAR(512) NOT NULL,
    template_type VARCHAR(64) NOT NULL DEFAULT 'notification',
    status VARCHAR(32) NOT NULL DEFAULT 'sent',
    error_detail TEXT,
    created_at VARCHAR(255) NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_settings (
    key VARCHAR(128) PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at VARCHAR(255) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tenants_status ON tenants(status);
CREATE INDEX IF NOT EXISTS idx_platform_audit_logs_created ON platform_audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_tenant_roles_tenant ON tenant_roles(tenant_id, role_key);
CREATE INDEX IF NOT EXISTS idx_tenant_files_tenant ON tenant_files(tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_email_logs_tenant ON email_logs(tenant_id, created_at);

INSERT OR IGNORE INTO tenant_websites (
    tenant_id, template_key, status, site_title, tagline, hero_title, hero_subtitle,
    secondary_color, accent_color, navigation_json, sections_json, contact_json, footer_json,
    published_at, updated_at
) VALUES (
    'tenant_kgisl_eihub',
    'academic_lab',
    'published',
    'EI HUB TECH — KGISL Institute of Technology',
    'Embedded & IoT Hardware Innovation Lab',
    'Empowering Hardware Innovation & Lab Operations',
    'Borrow embedded components, manage lab inventory, and track project approvals seamlessly.',
    '#1E40AF',
    '#0EA5E9',
    '[{"label":"Home","href":"/site"},{"label":"Login","href":"/login"}]',
    '[{"title":"Hardware Inventory","body":"Browse real-time availability of microcontrollers, sensors, and lab kits."},{"title":"Digital Approvals","body":"Fast faculty review, QR receipt verification, and automated return reminders."}]',
    '{"email":"eihubsoi@gmail.com","address":"KGISL Campus, Saravanampatti, Coimbatore"}',
    '{"copyright":"© KGISL Institute of Technology — EI HUB TECH"}',
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
);

INSERT OR IGNORE INTO tenant_roles (id, tenant_id, role_key, display_name, permissions_json, is_system, created_at, updated_at)
VALUES
    ('role_kgisl_student', 'tenant_kgisl_eihub', 'student', 'Student', '["components:read","requests:create","requests:read_own","notifications:read_own"]', 1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    ('role_kgisl_faculty', 'tenant_kgisl_eihub', 'faculty', 'Faculty', '["components:read","components:write","requests:approve","purchases:manage","reports:read"]', 1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    ('role_kgisl_admin', 'tenant_kgisl_eihub', 'admin', 'Tenant Admin', '["*"]', 1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

INSERT OR IGNORE INTO platform_settings (key, value_json, updated_at)
VALUES
    ('registration_mode', '{"allow_self_signup":true,"require_domain_verification":false}', strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    ('free_tier_limits', '{"d1_daily_write_ceiling":100000,"signed_api_daily_ceiling":20000,"brevo_daily_email_ceiling":300,"max_upload_bytes":2097152}', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

INSERT OR IGNORE INTO schema_migrations (version, applied_at)
VALUES ('008_add_phase_b_website_storage_roles', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
