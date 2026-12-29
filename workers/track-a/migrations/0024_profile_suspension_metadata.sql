-- 0024: Profile suspension metadata for batch deactivation & manual suspension tracking
ALTER TABLE profiles ADD COLUMN suspended_reason TEXT;
ALTER TABLE profiles ADD COLUMN suspended_at TEXT;
