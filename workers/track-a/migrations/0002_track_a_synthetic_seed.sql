-- Synthetic-only seed for local Track A Worker testing (zero production data)
INSERT OR IGNORE INTO tenant_plans (id, name, max_users, max_components, max_emails_per_day, max_storage_mb, custom_domain_allowed, created_at)
VALUES ('starter', 'Institution Starter', 2000, 5000, 300, 1024, 1, '2026-12-09T00:00:00Z');

INSERT OR IGNORE INTO tenants (id, slug, name, status, plan_id, d1_database_id, created_at, updated_at)
VALUES
  ('tenant_kgisl_eihub', 'kgisl', 'KGISL EI HUB (Synthetic Local)', 'active', 'starter', NULL, '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z'),
  ('tenant_other_lab', 'other', 'Other Synthetic Lab', 'active', 'starter', NULL, '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z'),
  ('tenant_suspended_lab', 'suspended', 'Suspended Synthetic Lab', 'suspended', 'starter', NULL, '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z');

INSERT OR IGNORE INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, ssl_status, created_at)
VALUES
  ('dom_kgisl_local', 'tenant_kgisl_eihub', 'staging-eihub.test', 1, 'tok1', '2026-12-09T00:00:00Z', 'active', '2026-12-09T00:00:00Z'),
  ('dom_other_local', 'tenant_other_lab', 'other.local', 1, 'tok2', '2026-12-09T00:00:00Z', 'active', '2026-12-09T00:00:00Z'),
  ('dom_susp_local', 'tenant_suspended_lab', 'suspended.local', 1, 'tok3', '2026-12-09T00:00:00Z', 'active', '2026-12-09T00:00:00Z');

INSERT OR IGNORE INTO tenant_settings (tenant_id, template_key, brand_name, primary_color, allowed_email_domains_json, brevo_sender_name, updated_at)
VALUES
  ('tenant_kgisl_eihub', 'academic_lab', 'EI HUB TECH', '#0B1F4A', '["synthetic.local"]', 'EI HUB Support', '2026-12-09T00:00:00Z'),
  ('tenant_other_lab', 'academic_lab', 'Other Lab', '#111827', '["other.edu"]', 'Other Support', '2026-12-09T00:00:00Z');

INSERT OR IGNORE INTO tenant_websites (tenant_id, template_key, status, site_title, tagline, updated_at, published_at)
VALUES
  ('tenant_kgisl_eihub', 'academic_lab', 'published', 'EI HUB TECH Portal', 'Synthetic Local Portal', '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z'),
  ('tenant_other_lab', 'academic_lab', 'draft', 'Other Draft Portal', 'Draft Only', '2026-12-09T00:00:00Z', NULL);

INSERT OR IGNORE INTO tenant_roles (id, tenant_id, role_key, display_name, permissions_json, is_system, created_at, updated_at)
VALUES
  ('role_1', 'tenant_kgisl_eihub', 'student', 'Student', '["components:read","requests:create"]', 1, '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z'),
  ('role_2', 'tenant_kgisl_eihub', 'faculty', 'Faculty', '["components:write","requests:approve"]', 1, '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z');

INSERT OR IGNORE INTO platform_admins (id, firebase_uid, email, is_active, created_at)
VALUES ('pa_1', 'uid_platform_1', 'platform@synthetic.local', 1, '2026-12-09T00:00:00Z');

INSERT OR IGNORE INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at)
VALUES
  ('prof_admin', 'tenant_kgisl_eihub', 'uid_admin_1', 'admin@synthetic.local', 'Synthetic Admin', 'admin', 1, '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z'),
  ('prof_faculty', 'tenant_kgisl_eihub', 'uid_faculty_1', 'faculty@synthetic.local', 'Synthetic Faculty', 'faculty', 1, '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z'),
  ('prof_student1', 'tenant_kgisl_eihub', 'uid_student_1', 'student1@synthetic.local', 'Synthetic Student 1', 'student', 1, '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z'),
  ('prof_student2', 'tenant_kgisl_eihub', 'uid_student_2', 'student2@synthetic.local', 'Synthetic Student 2', 'student', 1, '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z'),
  ('prof_other_admin', 'tenant_other_lab', 'uid_other_admin', 'admin@other.edu', 'Other Admin', 'admin', 1, '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z');

INSERT OR IGNORE INTO components (id, tenant_id, name, category, total_stock, available_stock, location, created_at, updated_at)
VALUES
  ('comp_esp32', 'tenant_kgisl_eihub', 'ESP32 Dev Module', 'Microcontrollers', 10, 8, 'Lab A', '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z'),
  ('comp_other', 'tenant_other_lab', 'Other Sensor', 'Sensors', 5, 5, 'Lab Z', '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z');

INSERT OR IGNORE INTO requests (id, tenant_id, request_code, verification_token, student_id, component_id, quantity, status, notes, items_json, purpose, created_at, updated_at)
VALUES
  ('req_k1', 'tenant_kgisl_eihub', 'REQ-2026-001', 'vtok_k1', 'prof_student1', 'comp_esp32', 1, 'pending', 'IoT Lab Project', '[{"component_id":"comp_esp32","quantity":1}]', 'IoT Lab Project', '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z'),
  ('req_k2', 'tenant_kgisl_eihub', 'REQ-2026-002', 'vtok_k2', 'prof_student2', 'comp_esp32', 1, 'approved', 'Robotics', '[{"component_id":"comp_esp32","quantity":1}]', 'Robotics', '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z'),
  ('req_o1', 'tenant_other_lab', 'REQ-OTH-001', 'vtok_o1', 'prof_other_admin', 'comp_other', 1, 'pending', 'Other Lab', '[]', 'Other Lab', '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z');

INSERT OR IGNORE INTO tenant_files (id, tenant_id, uploaded_by_uid, original_filename, stored_filename, storage_path, mime_type, size_bytes, purpose, created_at)
VALUES
  ('file_k1', 'tenant_kgisl_eihub', 'uid_admin_1', 'spec.pdf', 'spec_1.pdf', 'tenant_kgisl_eihub/spec_1.pdf', 'application/pdf', 1024, 'general', '2026-12-09T00:00:00Z'),
  ('file_o1', 'tenant_other_lab', 'uid_other_admin', 'secret_other.pdf', 'secret_other.pdf', 'tenant_other_lab/secret_other.pdf', 'application/pdf', 2048, 'general', '2026-12-09T00:00:00Z');
