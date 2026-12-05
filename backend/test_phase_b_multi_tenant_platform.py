"""
Phase B+ Backend Test Suite:
- Super Admin Control Plane (/api/platform/*)
- Tenant Admin Dashboard & Website Provisioning (/api/tenant-admin/*, /api/public/website)
- Tenant-Scoped Storage (/api/storage/*)
- Cross-tenant isolation & authorization checks
- Migration 008 idempotency & data preservation
"""
import asyncio
import os
import sqlite3
import tempfile
import unittest
import uuid
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app, db_execute, db_query, get_current_user
from app.tenant import DEFAULT_TENANT_ID
from migrations.migrate import apply_phase_a_tenant_migrations_sqlite, apply_phase_b_migrations_sqlite


class TestPhaseBMultiTenantPlatform(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        app.dependency_overrides.clear()
        self.tmp_storage = tempfile.mkdtemp(prefix="eihub_storage_test_")
        self.env_patch = patch.dict(os.environ, {"TENANT_STORAGE_ROOT": self.tmp_storage})
        self.env_patch.start()

        async def _seed():
            await db_execute(
                "INSERT OR IGNORE INTO platform_admins (id, firebase_uid, email, is_active, created_at) VALUES ('pa_1', 'super-uid-1', 'super@eihub.local', 1, '2026-01-01T00:00:00Z')"
            )

        asyncio.run(_seed())

    def tearDown(self):
        app.dependency_overrides.clear()
        self.env_patch.stop()

    def _as_super_admin(self):
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "super-uid-1",
            "firebase_uid": "super-uid-1",
            "email": "super@eihub.local",
            "role": "super_admin",
            "tenant_id": DEFAULT_TENANT_ID,
        }

    def _as_tenant_admin(self, tenant_id: str = DEFAULT_TENANT_ID, uid: str = "t-admin-1"):
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": uid,
            "firebase_uid": uid,
            "email": f"{uid}@kgkite.ac.in",
            "role": "admin",
            "tenant_id": tenant_id,
        }

    def test_super_admin_required_for_platform_routes(self):
        self._as_tenant_admin()
        for path in ("/api/platform/overview", "/api/platform/tenants", "/api/platform/settings", "/api/platform/audit-logs"):
            res = self.client.get(path)
            self.assertEqual(res.status_code, 403, f"Tenant admin must not access {path}")

    def test_super_admin_tenant_lifecycle_and_default_protection(self):
        self._as_super_admin()
        # Overview
        ov = self.client.get("/api/platform/overview")
        self.assertEqual(ov.status_code, 200)
        self.assertTrue(ov.json()["health"]["zero_billing_mode"])

        # Protect default tenant from suspend/archive/delete
        self.assertEqual(self.client.post(f"/api/platform/tenants/{DEFAULT_TENANT_ID}/suspend").status_code, 400)
        self.assertEqual(self.client.post(f"/api/platform/tenants/{DEFAULT_TENANT_ID}/archive").status_code, 400)
        self.assertEqual(self.client.delete(f"/api/platform/tenants/{DEFAULT_TENANT_ID}?confirm_slug=kgisl").status_code, 400)

        # Create a new tenant
        slug = f"demo-college-{uuid.uuid4().hex[:6]}"
        create_res = self.client.post(
            "/api/platform/tenants",
            json={
                "slug": slug,
                "name": "Demo College Lab",
                "primary_color": "#1E3A8A",
                "allowed_email_domains": ["democollege.edu"],
                "admin_email": "admin@democollege.edu",
            },
        )
        self.assertEqual(create_res.status_code, 201, create_res.text)
        tid = create_res.json()["id"]

        # Detail & Patch
        det = self.client.get(f"/api/platform/tenants/{tid}")
        self.assertEqual(det.status_code, 200)
        self.assertEqual(det.json()["tenant"]["slug"], slug)

        upd = self.client.patch(f"/api/platform/tenants/{tid}", json={"support_notes": "VIP onboarding"})
        self.assertEqual(upd.status_code, 200)

        # Suspend -> Reactivate -> Archive -> Delete (fails without archive or wrong slug)
        self.assertEqual(self.client.post(f"/api/platform/tenants/{tid}/suspend").json()["status"], "suspended")
        self.assertEqual(self.client.post(f"/api/platform/tenants/{tid}/reactivate").json()["status"], "active")
        self.assertEqual(self.client.delete(f"/api/platform/tenants/{tid}?confirm_slug={slug}").status_code, 400)

        self.assertEqual(self.client.post(f"/api/platform/tenants/{tid}/archive").json()["status"], "archived")
        self.assertEqual(self.client.delete(f"/api/platform/tenants/{tid}?confirm_slug=wrong").status_code, 400)
        self.assertEqual(self.client.delete(f"/api/platform/tenants/{tid}?confirm_slug={slug}").status_code, 200)

        # Audit logs recorded
        logs = self.client.get("/api/platform/audit-logs")
        self.assertEqual(logs.status_code, 200)
        self.assertGreaterEqual(len(logs.json()["items"]), 1)

    def test_tenant_admin_website_sanitization_roles_and_public_view(self):
        self._as_tenant_admin()
        ov = self.client.get("/api/tenant-admin/overview")
        self.assertEqual(ov.status_code, 200)

        # Unsafe URL rejected
        bad_set = self.client.put("/api/tenant-admin/settings", json={"logo_url": "javascript:alert(1)"})
        self.assertEqual(bad_set.status_code, 400)

        # Update website with XSS payload -> HTML stripped
        upd = self.client.put(
            "/api/tenant-admin/website",
            json={
                "template_key": "research_portal",
                "site_title": "<b>EI HUB</b><script>alert(1)</script>",
                "hero_title": "Research Portal",
                "sections": [{"title": "<i>Labs</i>", "body": "Open 24/7"}],
            },
        )
        self.assertEqual(upd.status_code, 200)

        pub = self.client.get("/api/public/website")
        self.assertEqual(pub.status_code, 200)
        self.assertNotIn("<script>", pub.json()["site_title"])
        self.assertEqual(pub.json()["site_title"], "EI HUBalert(1)")

        # Suspend website -> public returns 503 -> restore -> 200
        self.assertEqual(self.client.post("/api/tenant-admin/website/suspend").status_code, 200)
        self.assertEqual(self.client.get("/api/public/website").status_code, 503)
        self.assertEqual(self.client.post("/api/tenant-admin/website/restore").status_code, 200)
        self.assertEqual(self.client.get("/api/public/website").status_code, 200)

        # Roles CRUD
        role_res = self.client.post(
            "/api/tenant-admin/roles",
            json={"role_key": "lab_assistant", "display_name": "Lab Assistant", "permissions": ["components:read"]},
        )
        self.assertEqual(role_res.status_code, 201)
        roles_list = self.client.get("/api/tenant-admin/roles").json()["items"]
        self.assertTrue(any(r["role_key"] == "lab_assistant" for r in roles_list))

        # Export
        exp = self.client.get("/api/tenant-admin/export")
        self.assertEqual(exp.status_code, 200)
        self.assertEqual(exp.json()["tenant_id"], DEFAULT_TENANT_ID)

    def test_cross_tenant_admin_blocked(self):
        self._as_tenant_admin(tenant_id="tenant_other")
        self.assertEqual(self.client.get("/api/tenant-admin/overview").status_code, 403)
        self.assertEqual(self.client.get("/api/tenant-admin/export").status_code, 403)

    def test_tenant_storage_upload_magic_bytes_download_delete_and_orphan_cleanup(self):
        self._as_tenant_admin()
        valid_png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
        up = self.client.post(
            "/api/storage/upload",
            data={"purpose": "logo"},
            files={"file": ("logo.png", valid_png, "image/png")},
        )
        self.assertEqual(up.status_code, 201, up.text)
        fid = up.json()["id"]

        # Spoofed MIME rejected
        bad = self.client.post(
            "/api/storage/upload",
            data={"purpose": "logo"},
            files={"file": ("evil.png", b"<script>alert(1)</script>", "image/png")},
        )
        self.assertEqual(bad.status_code, 400)

        # Download & Delete
        dl = self.client.get(f"/api/storage/files/{fid}")
        self.assertEqual(dl.status_code, 200)
        self.assertEqual(dl.content, valid_png)

        # Create orphan file on disk and test cleanup
        t_dir = os.path.join(self.tmp_storage, DEFAULT_TENANT_ID)
        with open(os.path.join(t_dir, "orphan.png"), "wb") as f:
            f.write(valid_png)
        cln = self.client.post("/api/storage/cleanup-orphans")
        self.assertEqual(cln.status_code, 200)
        self.assertEqual(cln.json()["removed_orphans"], 1)

        del_res = self.client.delete(f"/api/storage/files/{fid}")
        self.assertEqual(del_res.status_code, 200)

    def test_migration_008_idempotency_and_preservation(self):
        conn = sqlite3.connect(":memory:")
        conn.executescript(
            """
            CREATE TABLE schema_migrations (version VARCHAR(255) PRIMARY KEY, applied_at VARCHAR(255) NOT NULL);
            CREATE TABLE profiles (id VARCHAR(255) PRIMARY KEY, firebase_uid VARCHAR(255), email VARCHAR(255), full_name VARCHAR(255), role VARCHAR(255), department VARCHAR(255), phone VARCHAR(255), register_number VARCHAR(255), roll_number VARCHAR(255), institution VARCHAR(255), year_of_study VARCHAR(255), faculty_id VARCHAR(255), username VARCHAR(255), is_active INTEGER DEFAULT 1, auth_sync_status VARCHAR(64), created_at VARCHAR(255), updated_at VARCHAR(255));
            CREATE TABLE components (id VARCHAR(255) PRIMARY KEY, name VARCHAR(255));
            CREATE TABLE requests (id VARCHAR(255) PRIMARY KEY, student_id VARCHAR(255), status VARCHAR(64), verification_token VARCHAR(255), request_code VARCHAR(255));
            CREATE UNIQUE INDEX idx_requests_verification_token_unique ON requests(verification_token) WHERE verification_token IS NOT NULL AND verification_token != '';
            CREATE UNIQUE INDEX idx_requests_request_code_unique ON requests(request_code) WHERE request_code IS NOT NULL AND request_code != '';
            CREATE TABLE purchase_orders (id VARCHAR(255) PRIMARY KEY);
            CREATE TABLE notifications (id VARCHAR(255) PRIMARY KEY, user_id VARCHAR(255));
            CREATE TABLE reminder_logs (id VARCHAR(255) PRIMARY KEY);
            CREATE TABLE audit_logs (id VARCHAR(255) PRIMARY KEY, created_at VARCHAR(255));
            CREATE TABLE otp_verifications (id VARCHAR(255) PRIMARY KEY, email VARCHAR(255));
            CREATE TABLE suppliers (id VARCHAR(255) PRIMARY KEY, gstin VARCHAR(64));
            CREATE TABLE purchase_invoices (id VARCHAR(255) PRIMARY KEY, created_at VARCHAR(255));
            CREATE TABLE purchase_invoice_items (id VARCHAR(255) PRIMARY KEY, invoice_id VARCHAR(255));
            CREATE TABLE account_deletion_jobs (
                op_id VARCHAR(255) PRIMARY KEY,
                profile_id VARCHAR(255) NOT NULL,
                firebase_uid VARCHAR(255) NOT NULL DEFAULT '',
                deletion_mode VARCHAR(32) NOT NULL DEFAULT 'delete' CHECK (deletion_mode IN ('delete', 'deactivate')),
                requires_auth_cleanup INTEGER NOT NULL DEFAULT 1,
                requires_firestore_cleanup INTEGER NOT NULL DEFAULT 1,
                auth_done INTEGER NOT NULL DEFAULT 0,
                firestore_done INTEGER NOT NULL DEFAULT 0,
                status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'exhausted')),
                worker_token VARCHAR(255),
                attempts INTEGER NOT NULL DEFAULT 0,
                max_attempts INTEGER NOT NULL DEFAULT 5,
                next_retry_at VARCHAR(255),
                lease_expires_at VARCHAR(255),
                last_error_category VARCHAR(128),
                created_at VARCHAR(255) NOT NULL DEFAULT '',
                updated_at VARCHAR(255) NOT NULL DEFAULT ''
            );
            CREATE INDEX idx_account_deletion_jobs_status_next_retry ON account_deletion_jobs(status, next_retry_at);
            CREATE INDEX idx_account_deletion_jobs_profile_id ON account_deletion_jobs(profile_id);
            CREATE UNIQUE INDEX idx_account_deletion_jobs_active_profile ON account_deletion_jobs(profile_id) WHERE status IN ('pending', 'in_progress');
            INSERT INTO schema_migrations VALUES ('001_add_request_verification_token', '2026-01-01');
            INSERT INTO schema_migrations VALUES ('002_backfill_request_verification_tokens_d1', '2026-01-01');
            INSERT INTO schema_migrations VALUES ('003_add_request_code_and_profile_sync_status', '2026-01-01');
            INSERT INTO schema_migrations VALUES ('004_add_account_deletion_recovery', '2026-01-01');
            INSERT INTO profiles (id, email, full_name, role) VALUES ('p1', 'u@kgkite.ac.in', 'User 1', 'student');
            """
        )
        apply_phase_a_tenant_migrations_sqlite(conn)
        first = apply_phase_b_migrations_sqlite(conn)
        second = apply_phase_b_migrations_sqlite(conn)
        self.assertEqual(first, ["008_add_phase_b_website_storage_roles"])
        self.assertEqual(second, [])
        cnt = conn.execute("SELECT COUNT(*) FROM profiles WHERE tenant_id = 'tenant_kgisl_eihub'").fetchone()[0]
        self.assertEqual(cnt, 1)
        conn.close()

    def test_audit_01_draft_website_hidden_publicly_and_tenant_admin_preview_isolated(self):
        self._as_tenant_admin()
        asyncio.run(
            db_execute(
                "UPDATE tenant_websites SET status = 'draft', hero_title = 'SECRET DRAFT HERO' WHERE tenant_id = ?",
                [DEFAULT_TENANT_ID],
            )
        )
        try:
            # Public route must NOT expose draft content
            pub = self.client.get("/api/public/website")
            self.assertEqual(pub.status_code, 404)
            self.assertNotIn("SECRET DRAFT HERO", pub.text)

            # Authenticated Tenant A admin can preview Tenant A's draft
            prev = self.client.get("/api/tenant-admin/website/preview")
            self.assertEqual(prev.status_code, 200)
            self.assertEqual(prev.json()["hero_title"], "SECRET DRAFT HERO")

            # Tenant B admin cannot preview Tenant A's draft
            self._as_tenant_admin(tenant_id="tenant_other", uid="b-admin-1")
            prev_b = self.client.get("/api/tenant-admin/website/preview")
            self.assertEqual(prev_b.status_code, 403)
        finally:
            asyncio.run(
                db_execute(
                    "UPDATE tenant_websites SET status = 'published', hero_title = 'Empowering Hardware Innovation & Lab Operations' WHERE tenant_id = ?",
                    [DEFAULT_TENANT_ID],
                )
            )

    def test_audit_03_public_website_assets_vs_private_files(self):
        valid_png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
        # Student cannot upload website_logo
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "stud-1",
            "firebase_uid": "stud-1",
            "email": "stud@kgkite.ac.in",
            "role": "student",
            "tenant_id": DEFAULT_TENANT_ID,
        }
        stud_up = self.client.post(
            "/api/storage/upload",
            data={"purpose": "website_logo"},
            files={"file": ("logo.png", valid_png, "image/png")},
        )
        self.assertEqual(stud_up.status_code, 403)

        # Admin uploads website_logo and general private file
        self._as_tenant_admin()
        logo_up = self.client.post(
            "/api/storage/upload",
            data={"purpose": "website_logo"},
            files={"file": ("logo.png", valid_png, "image/png")},
        )
        self.assertEqual(logo_up.status_code, 201)
        logo_id = logo_up.json()["id"]

        priv_up = self.client.post(
            "/api/storage/upload",
            data={"purpose": "general"},
            files={"file": ("private.png", valid_png, "image/png")},
        )
        self.assertEqual(priv_up.status_code, 201)
        priv_id = priv_up.json()["id"]

        # Unauthenticated visitor can load published website_logo via /public/, NOT general file
        app.dependency_overrides.clear()
        pub_logo = self.client.get(f"/api/storage/public/{logo_id}")
        self.assertEqual(pub_logo.status_code, 200)
        self.assertEqual(pub_logo.content, valid_png)

        pub_priv = self.client.get(f"/api/storage/public/{priv_id}")
        self.assertEqual(pub_priv.status_code, 404)

        priv_auth = self.client.get(f"/api/storage/files/{priv_id}")
        self.assertEqual(priv_auth.status_code, 401)

        # Cross-tenant user cannot download Tenant A's private file
        self._as_tenant_admin(tenant_id="tenant_other", uid="b-admin-1")
        cross_priv = self.client.get(f"/api/storage/files/{priv_id}")
        self.assertEqual(cross_priv.status_code, 403)

    def test_audit_04_delete_tenant_aborts_on_table_delete_failure(self):
        self._as_super_admin()
        slug = f"abort-del-{uuid.uuid4().hex[:6]}"
        res = self.client.post("/api/platform/tenants", json={"slug": slug, "name": "Abort Delete Co"})
        self.assertEqual(res.status_code, 201)
        tid = res.json()["id"]
        self.assertEqual(self.client.post(f"/api/platform/tenants/{tid}/archive").status_code, 200)

        import app.main as main_mod

        orig_execute = main_mod.db_execute

        async def failing_execute(sql, params=None):
            if "DELETE FROM profiles WHERE tenant_id = ?" in sql:
                raise RuntimeError("Simulated D1 failure")
            return await orig_execute(sql, params)

        with patch("app.main.db_execute", side_effect=failing_execute):
            del_res = self.client.delete(f"/api/platform/tenants/{tid}?confirm_slug={slug}")
            self.assertEqual(del_res.status_code, 500)

        # Tenant record must still exist (partial deletion did not remove tenants row)
        det = self.client.get(f"/api/platform/tenants/{tid}")
        self.assertEqual(det.status_code, 200)

    def test_audit_05_vercel_cron_hobby_compliant(self):
        import json as _json

        v_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "vercel.json")
        with open(v_path, "r", encoding="utf-8") as f:
            cfg = _json.load(f)
        crons = cfg.get("crons", [])
        self.assertLessEqual(len(crons), 2)
        for c in crons:
            sched = c.get("schedule", "")
            self.assertFalse(sched.startswith("*/"), f"Sub-daily cron '{sched}' violates Vercel Hobby limits")


if __name__ == "__main__":
    unittest.main()
