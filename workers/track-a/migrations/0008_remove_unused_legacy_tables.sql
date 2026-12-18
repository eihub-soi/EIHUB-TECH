-- Migration 0008: Remove verified unused legacy tables from ei-hub-soi
-- Safe, idempotent cleanup (DROP TABLE IF EXISTS).
-- Do NOT run against production without separate explicit approval and fresh pre-cleanup backup.

DROP TABLE IF EXISTS reminder_logs;
DROP TABLE IF EXISTS suppliers;
DROP TABLE IF EXISTS tenant_usage_metrics;
DROP TABLE IF EXISTS password_resets;
