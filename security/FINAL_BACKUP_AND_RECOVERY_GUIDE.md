# EI HUB TECH — Final Backup and Recovery Guide

**Budget Constraint:** ₹0 (Zero billing)

---

## 1. Cloudflare D1 Backup (Zero-Cost Manual / Scheduled Export)
Cloudflare D1 Free does not include paid automated point-in-time recovery. Before any production migration or destructive operation:
1. Export production D1 (`ei-hub-soi`) via Wrangler:
   ```powershell
   npx wrangler d1 export ei-hub-soi --remote --output=backups/d1_backup_YYYYMMDD.sql
   ```
2. Verify the exported SQL file is non-empty and contains `profiles`, `components`, `requests`, and `schema_migrations`.
3. Store encrypted/private backups offline (never commit `.sql` dumps with PII to Git).

## 2. Tenant-Level Export (Self-Service)
- Tenant Admins can export their own tenant's `profiles`, `components`, `requests`, and `purchase_orders` as JSON via `GET /api/tenant-admin/export` (or the "Export Tenant Data" button in `/admin/website`).

## 3. Recovery Procedures
- **Tenant Accidental Archive:** Super Admin clicks **Restore** (`POST /api/platform/tenants/{id}/restore`) — all tenant data is preserved intact.
- **D1 Restore from Backup:** Test restore on a local SQLite database first (`sqlite3 test_restore.db < backups/d1_backup_YYYYMMDD.sql`), verify row counts, and only then execute against D1 with owner authorization.
