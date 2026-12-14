-- 011: Centralized Department & Academic Year Management
CREATE TABLE IF NOT EXISTS departments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by TEXT,
  updated_by TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_departments_tenant_norm_unique
  ON departments (tenant_id, normalized_name);

CREATE INDEX IF NOT EXISTS idx_departments_tenant_active
  ON departments (tenant_id, is_active, name);

CREATE TABLE IF NOT EXISTS academic_years (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  display_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by TEXT,
  updated_by TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_academic_years_tenant_norm_unique
  ON academic_years (tenant_id, normalized_name);

CREATE INDEX IF NOT EXISTS idx_academic_years_tenant_active
  ON academic_years (tenant_id, is_active, display_order);

-- Seed initial default departments (idempotent via INSERT OR IGNORE)
INSERT OR IGNORE INTO departments (id, tenant_id, name, normalized_name, is_active) VALUES
  ('dept-ece', 'default', 'Electronics & Communication Engineering (ECE)', 'electronics & communication engineering (ece)', 1),
  ('dept-cse', 'default', 'Computer Science & Engineering (CSE)', 'computer science & engineering (cse)', 1),
  ('dept-it', 'default', 'Information Technology (IT)', 'information technology (it)', 1),
  ('dept-eee', 'default', 'Electrical & Electronics Engineering (EEE)', 'electrical & electronics engineering (eee)', 1),
  ('dept-mech', 'default', 'Mechanical Engineering', 'mechanical engineering', 1),
  ('dept-aimds', 'default', 'Artificial Intelligence & Data Science (AIMDS)', 'artificial intelligence & data science (aimds)', 1),
  ('dept-aiml', 'default', 'Artificial Intelligence & Machine Learning (AIML)', 'artificial intelligence & machine learning (aiml)', 1),
  ('dept-csbs', 'default', 'Computer Science & Business Systems (CSBS)', 'computer science & business systems (csbs)', 1),
  ('dept-ra', 'default', 'Robotics & Automation (R&A)', 'robotics & automation (r&a)', 1),
  ('dept-cys', 'default', 'Cyber Security (CYS)', 'cyber security (cys)', 1);

-- Seed initial default academic years (idempotent via INSERT OR IGNORE)
INSERT OR IGNORE INTO academic_years (id, tenant_id, name, normalized_name, display_order, is_active) VALUES
  ('yr-1', 'default', '1st Year', '1st year', 1, 1),
  ('yr-2', 'default', '2nd Year', '2nd year', 2, 1),
  ('yr-3', 'default', '3rd Year', '3rd year', 3, 1),
  ('yr-4', 'default', '4th Year', '4th year', 4, 1);

ALTER TABLE profiles ADD COLUMN department_id TEXT;
ALTER TABLE profiles ADD COLUMN academic_year_id TEXT;
