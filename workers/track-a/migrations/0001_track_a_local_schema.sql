-- Local synthetic Track A schema (mirrors production D1 tables without modifying production)
CREATE TABLE IF NOT EXISTS tenant_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  max_users INTEGER NOT NULL DEFAULT 2000,
  max_components INTEGER NOT NULL DEFAULT 5000,
  max_emails_per_day INTEGER NOT NULL DEFAULT 300,
  max_storage_mb INTEGER NOT NULL DEFAULT 0,
  custom_domain_allowed INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  plan_id TEXT NOT NULL DEFAULT 'starter',
  d1_database_id TEXT,
  support_notes TEXT DEFAULT '',
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenant_domains (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  hostname TEXT UNIQUE NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0,
  verification_token TEXT NOT NULL,
  verified_at TEXT,
  ssl_status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenant_settings (
  tenant_id TEXT PRIMARY KEY,
  template_key TEXT NOT NULL DEFAULT 'academic_lab',
  brand_name TEXT NOT NULL DEFAULT 'EI HUB',
  logo_url TEXT,
  primary_color TEXT DEFAULT '#0B1F4A',
  allowed_email_domains_json TEXT NOT NULL DEFAULT '[]',
  brevo_sender_name TEXT DEFAULT 'EI HUB Support',
  brevo_reply_to TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenant_websites (
  tenant_id TEXT PRIMARY KEY,
  template_key TEXT NOT NULL DEFAULT 'academic_lab',
  status TEXT NOT NULL DEFAULT 'published',
  site_title TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  hero_title TEXT NOT NULL DEFAULT '',
  hero_subtitle TEXT NOT NULL DEFAULT '',
  secondary_color TEXT NOT NULL DEFAULT '#1E40AF',
  accent_color TEXT NOT NULL DEFAULT '#0EA5E9',
  navigation_json TEXT NOT NULL DEFAULT '[]',
  sections_json TEXT NOT NULL DEFAULT '[]',
  contact_json TEXT NOT NULL DEFAULT '{}',
  footer_json TEXT NOT NULL DEFAULT '{}',
  published_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenant_roles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  role_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  permissions_json TEXT NOT NULL DEFAULT '[]',
  is_system INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  firebase_uid TEXT,
  email TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL,
  department TEXT DEFAULT 'SOI',
  roll_number TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS components (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT DEFAULT '',
  total_stock INTEGER NOT NULL DEFAULT 0,
  available_stock INTEGER NOT NULL DEFAULT 0,
  location TEXT DEFAULT '',
  image_url TEXT DEFAULT '',
  unit TEXT DEFAULT 'pcs',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  request_code TEXT,
  verification_token TEXT,
  student_id TEXT NOT NULL,
  component_id TEXT NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending',
  notes TEXT DEFAULT '',
  reject_reason TEXT DEFAULT '',
  requested_at TEXT,
  reviewed_by TEXT,
  reviewed_at TEXT,
  return_requested_at TEXT,
  returned_at TEXT,
  return_reviewed_by TEXT,
  items_json TEXT NOT NULL DEFAULT '[]',
  purpose TEXT DEFAULT '',
  remarks TEXT DEFAULT '',
  approved_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  po_number TEXT NOT NULL,
  supplier_name TEXT NOT NULL,
  component_id TEXT,
  component_name TEXT,
  component_category TEXT,
  quantity INTEGER DEFAULT 0,
  unit_cost REAL DEFAULT 0,
  total_cost REAL NOT NULL DEFAULT 0,
  purchased_by TEXT,
  purchased_by_name TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  total_amount REAL NOT NULL DEFAULT 0,
  created_by TEXT,
  purchased_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT,
  actor_id TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  entity_type TEXT DEFAULT 'system',
  entity_id TEXT,
  details TEXT DEFAULT '{}',
  details_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_admins (
  id TEXT PRIMARY KEY,
  firebase_uid TEXT UNIQUE NOT NULL,
  email TEXT UNIQUE NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_audit_logs (
  id TEXT PRIMARY KEY,
  actor_uid TEXT NOT NULL,
  action TEXT NOT NULL,
  target_tenant_id TEXT,
  metadata_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenant_files (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  uploaded_by_uid TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  stored_filename TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'general',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  template_type TEXT NOT NULL DEFAULT 'notification',
  status TEXT NOT NULL DEFAULT 'sent',
  error_detail TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS edge_nonces (
  nonce TEXT PRIMARY KEY,
  host TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS otp_verifications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  email TEXT NOT NULL,
  otp_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  is_used INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS account_deletion_jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
