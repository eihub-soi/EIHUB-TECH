-- 0015: Consolidate migration tracking into Wrangler's d1_migrations
-- Legacy pre-Wrangler schema_migrations (versions 001-008) is superseded by d1_migrations.
DROP TABLE IF EXISTS schema_migrations;
