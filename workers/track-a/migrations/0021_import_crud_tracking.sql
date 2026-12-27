-- Migration: 0021_import_crud_tracking.sql
-- Adds description, location, status, and updated_at to import_job_items
-- for full CRUD, safe stock-reversal deletion, and batch archiving.

ALTER TABLE import_job_items ADD COLUMN description TEXT DEFAULT '';
ALTER TABLE import_job_items ADD COLUMN location TEXT DEFAULT '';
ALTER TABLE import_job_items ADD COLUMN status TEXT DEFAULT 'active';
ALTER TABLE import_job_items ADD COLUMN updated_at TEXT DEFAULT '';
