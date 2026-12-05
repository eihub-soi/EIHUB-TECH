# EI HUB TECH — Multi-Tenant Database Design (Gap-Resolved)

**Status:** **GAP-RESOLVED DESIGN — DO NOT RUN ON PRODUCTION `ei-hub-soi`**

---

## 1. Cloudflare D1 Limits & Strategy
- **Workers Free:** max 10 DBs / 500 MB each. **Workers Paid:** up to 1,000,000 DBs (100,000 included) / 10 GB each (`developers.cloudflare.com`).
- **Recommended:** Shared D1 (`tenant_id` on all tenant-owned tables) for Phases A–D, evolving to Hybrid (`D1ClientRegistry` routing `tenants.d1_database_id`) in Phase E.

---

## 2. New Platform-Wide Tables
1. `tenants` (`id`, `slug`, `name`, `status` IN `('provisioning','active','suspended','archived')`, `plan_id`, `d1_database_id`, `archived_at`, `created_at`, `updated_at`)
2. `tenant_domains` (`id`, `tenant_id`, `hostname`, `is_primary`, `verification_token`, `verified_at`, `ssl_status`, `created_at`)
3. `tenant_settings` (`tenant_id`, `template_key`, `brand_name`, `logo_url`, `primary_color`, `allowed_email_domains_json`, `brevo_sender_name`, `brevo_reply_to`, `updated_at`)
4. `tenant_plans` (`id`, `name`, `max_users`, `max_components`, `max_emails_per_day`, `max_storage_mb`, `custom_domain_allowed`)
5. `tenant_usage_metrics` (`(tenant_id, metric_date)` PK, `api_requests`, `emails_sent`, `storage_bytes`)
6. `platform_admins` (`id`, `firebase_uid`, `email`, `is_active`)
7. `platform_audit_logs` (`id`, `actor_uid`, `action`, `target_tenant_id`, `metadata_json`, `created_at`) — *added for `GAP-MT-06`*.

---

## 3. Complete Classification & Modifications of Existing 14 Tables (`GAP-MT-02`, `GAP-MT-04`, `GAP-MT-05`)

- **`profiles` (Rebuild Required — `GAP-MT-02`):** SQLite/D1 cannot drop inline `email VARCHAR(255) UNIQUE` (`main.py:835`) via `ALTER TABLE`. Migration `006`/`007` rebuilds `profiles` into `profiles_new` preserving all 16 existing columns (`id`, `firebase_uid`, `email`, `full_name`, `role`, `department`, `phone`, `register_number`, `roll_number`, `institution`, `year_of_study`, `faculty_id`, `username`, `is_active`, `auth_sync_status`, `created_at`, `updated_at`) + `tenant_id VARCHAR(64) NOT NULL`, replacing global `email UNIQUE` with `UNIQUE(tenant_id, email)` and `UNIQUE(tenant_id, firebase_uid)`.
- **`components`, `requests`, `purchase_orders`, `notifications`, `reminder_logs`, `audit_logs`, `otp_verifications`, `suppliers`, `purchase_invoices`, `purchase_invoice_items`:** Add `tenant_id VARCHAR(64) NOT NULL` + leading `tenant_id` in all unique and lookup indexes.
- **`account_deletion_jobs` (`GAP-MT-05`):** Add `tenant_id VARCHAR(64) NOT NULL`; update `idx_account_deletion_jobs_active_profile` to `(tenant_id, profile_id) WHERE status IN ('pending', 'in_progress')`.
- **`password_resets` (`GAP-MT-04`):** Confirmed **obsolete** (`0` references in `backend/app/`; password resets use Firebase OOB action codes). During Migration `006`, verify `COUNT(*) == 0` and archive/drop `DROP TABLE IF EXISTS password_resets` (or add `tenant_id` if non-empty).
- **`schema_migrations`:** System/internal shared migration ledger.
