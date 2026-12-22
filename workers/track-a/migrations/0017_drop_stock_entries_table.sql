-- 0017_drop_stock_entries_table.sql
-- Removes the duplicate stock_entries history table; Stock Entry History now queries
-- purchase_orders, components, and audit_logs directly as the single source of truth.

DROP INDEX IF EXISTS idx_stock_entries_created;
DROP INDEX IF EXISTS idx_stock_entries_tx;
DROP TABLE IF EXISTS stock_entries;
