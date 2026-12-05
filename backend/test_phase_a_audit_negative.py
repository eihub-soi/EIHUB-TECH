import asyncio
import os
import sqlite3
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app, db_execute, get_current_user
from app.tenant import DEFAULT_TENANT_ID, sign_edge_tenant_host, verify_edge_tenant_signature
from migrations.migrate import (
    MIGRATION_005,
    MIGRATION_006,
    MIGRATION_007,
    apply_001_sqlite,
    apply_002_sqlite,
    apply_003_sqlite,
    apply_004_sqlite,
    apply_phase_a_tenant_migrations_sqlite,
)


class TestPhaseAAuditNegative(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        app.dependency_overrides.clear()

    def tearDown(self):
        app.dependency_overrides.clear()

    def _signed_headers(self, key: str, method: str, path: str, host: str, nonce: str) -> dict:
        import uuid
        unique_nonce = f"{nonce}-{uuid.uuid4().hex[:8]}"
        ts = int(time.time())
        sig = sign_edge_tenant_host(key, method, path, host, ts, unique_nonce)
        return {
            "X-Tenant-Host": host,
            "X-Tenant-Host-Ts": str(ts),
            "X-Tenant-Host-Nonce": unique_nonce,
            "X-Tenant-Host-Sig": sig,
        }

    def _ensure_tenant_columns_and_seed(self):
        async def seed():
            from app.main import db_query
            for tbl in ("components", "profiles", "requests", "purchase_orders", "notifications", "audit_logs", "otp_verifications"):
                cols = {r["name"] for r in await db_query(f"PRAGMA table_info({tbl})")}
                if "tenant_id" not in cols:
                    await db_execute(f"ALTER TABLE {tbl} ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub'")
                if tbl == "profiles":
                    for col in ("register_number", "department", "year_of_study", "phone", "roll_number", "institution"):
                        if col not in cols:
                            await db_execute(f"ALTER TABLE profiles ADD COLUMN {col} VARCHAR(255)")
                if tbl == "requests":
                    for col in ("request_code", "verification_token", "reviewed_by", "return_reviewed_by"):
                        if col not in cols:
                            await db_execute(f"ALTER TABLE requests ADD COLUMN {col} VARCHAR(255)")
                if tbl == "purchase_orders":
                    if "component_category" not in cols:
                        await db_execute("ALTER TABLE purchase_orders ADD COLUMN component_category VARCHAR(255)")
                    if "created_at" not in cols:
                        await db_execute("ALTER TABLE purchase_orders ADD COLUMN created_at VARCHAR(255)")
            await db_execute(
                "INSERT OR IGNORE INTO tenants (id, slug, name, status, plan_id, d1_database_id, created_at, updated_at) VALUES (?, 'kgisl', 'KGISL EI HUB', 'active', 'starter', NULL, '2026-01-01', '2026-01-01')",
                [DEFAULT_TENANT_ID],
            )
            await db_execute(
                "INSERT OR IGNORE INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, ssl_status, created_at) VALUES ('dom_kgisl_prod', ?, 'testcase-ei.vercel.app', 1, 'tok-a', '2026-01-01', 'active', '2026-01-01')",
                [DEFAULT_TENANT_ID],
            )
            await db_execute(
                "INSERT OR IGNORE INTO tenants (id, slug, name, status, plan_id, d1_database_id, created_at, updated_at) VALUES ('tenant_beta', 'beta', 'Beta Hub', 'active', 'starter', NULL, '2026-01-01', '2026-01-01')"
            )
            await db_execute(
                "INSERT OR IGNORE INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, ssl_status, created_at) VALUES ('dom-beta', 'tenant_beta', 'beta.eihub.app', 1, 'tok-b', '2026-01-01', 'active', '2026-01-01')"
            )
            await db_execute(
                "INSERT OR IGNORE INTO tenant_settings (tenant_id, template_key, brand_name, primary_color, allowed_email_domains_json, updated_at) VALUES ('tenant_beta', 'academic_lab', 'Beta Tech Hub', '#112233', '[\"beta.edu\"]', '2026-01-01')"
            )
            await db_execute(
                "INSERT OR IGNORE INTO profiles (id, tenant_id, email, full_name, role, is_active) VALUES ('prof-beta-1', 'tenant_beta', 'admin@beta.edu', 'Beta Admin', 'admin', 1)"
            )
            await db_execute(
                "INSERT OR IGNORE INTO profiles (id, tenant_id, email, full_name, role, is_active) VALUES ('stud-beta-1', 'tenant_beta', 's@beta.edu', 'Beta Student', 'student', 1)"
            )
            await db_execute(
                "INSERT OR IGNORE INTO components (id, tenant_id, name, category, total_stock, available_stock, created_at) VALUES ('comp-beta-idor', 'tenant_beta', 'Beta IDOR', 'Sensors', 5, 5, '2026-01-01')"
            )
            await db_execute(
                "INSERT OR IGNORE INTO requests (id, tenant_id, student_id, component_id, quantity, status, requested_at, request_code, verification_token) VALUES ('req-beta-1', 'tenant_beta', 'stud-beta-1', 'comp-beta-idor', 1, 'pending', '2026-01-01T00:00:00Z', 'REQ-B1', 'tok_beta_verify_1234567890')"
            )
            await db_execute(
                "INSERT OR IGNORE INTO purchase_orders (id, tenant_id, po_number, supplier_name, component_id, component_name, component_category, quantity, unit_cost, total_cost, status, created_at) VALUES ('po-beta-1', 'tenant_beta', 'PO-B1', 'Beta Supply', 'comp-beta-idor', 'Beta IDOR', 'Sensors', 2, 10.0, 20.0, 'delivered', '2026-01-01')"
            )
            await db_execute(
                "INSERT OR IGNORE INTO notifications (id, tenant_id, user_id, title, message, type, is_read, created_at) VALUES ('notif-beta-1', 'tenant_beta', 'alpha-admin', 'Beta Secret', 'Cross-tenant leak', 'info', 0, '2026-01-01')"
            )
            await db_execute(
                "INSERT OR IGNORE INTO audit_logs (id, tenant_id, user_id, action, details, created_at) VALUES ('log-beta-1', 'tenant_beta', 'prof-beta-1', 'BETA_SECRET_ACTION', '{\"details\":{}}', '2026-01-01')"
            )

        asyncio.run(seed())

    def test_migration_005_to_007_idempotency_and_username_preservation(self):
        backup_path = os.path.abspath(
            os.path.join(os.path.dirname(__file__), "..", "backups", "eihub-d1-backup-2026-12-04.sql")
        )
        conn = sqlite3.connect(":memory:")
        try:
            with open(backup_path, "r", encoding="utf-8") as f:
                conn.executescript(f.read())
            apply_001_sqlite(conn)
            apply_002_sqlite(conn)
            apply_003_sqlite(conn)
            apply_004_sqlite(conn)

            # Seed username before 006 if column exists
            conn.execute("ALTER TABLE profiles ADD COLUMN username VARCHAR(255)")
            conn.execute("UPDATE profiles SET username = 'kept_user' WHERE id = (SELECT id FROM profiles LIMIT 1)")

            first = apply_phase_a_tenant_migrations_sqlite(conn)
            second = apply_phase_a_tenant_migrations_sqlite(conn)
            self.assertEqual(first, [MIGRATION_005, MIGRATION_006, MIGRATION_007])
            self.assertEqual(second, [])
            prof_cnt = conn.execute("SELECT COUNT(*) FROM profiles").fetchone()[0]
            self.assertEqual(prof_cnt, 178)
            kept = conn.execute("SELECT COUNT(*) FROM profiles WHERE username = 'kept_user'").fetchone()[0]
            self.assertEqual(kept, 1)
        finally:
            conn.close()

    def test_edge_signature_fail_closed_in_production_without_key(self):
        with patch.dict(os.environ, {"EDGE_TENANT_SIGNING_KEY": "", "EDGE_TENANT_SIGNING_KEY_PREV": ""}):
            with self.assertRaises(Exception) as ctx:
                asyncio.run(
                    verify_edge_tenant_signature(
                        method="GET",
                        path="/api/components",
                        headers={},
                        enforce_production=True,
                    )
                )
            self.assertEqual(getattr(ctx.exception, "status_code", None), 503)

    def test_edge_signature_method_and_path_tampering_rejected(self):
        key = "audit-edge-key-123"
        headers = self._signed_headers(key, "GET", "/api/components", "testcase-ei.vercel.app", "n-tamper-1")
        with patch.dict(os.environ, {"EDGE_TENANT_SIGNING_KEY": key}):
            res_path = self.client.get("/api/public/tenant-config", headers=headers)
            self.assertEqual(res_path.status_code, 403)

            headers_get = self._signed_headers(key, "GET", "/api/public/tenant-config", "testcase-ei.vercel.app", "n-tamper-2")
            res_method = self.client.post("/api/public/tenant-config", headers=headers_get)
            self.assertEqual(res_method.status_code, 403)

            res_direct = self.client.get("/api/public/tenant-config")
            self.assertEqual(res_direct.status_code, 403)

            headers_unknown = self._signed_headers(key, "GET", "/api/public/tenant-config", "evil.example.com", "n-tamper-3")
            res_unknown = self.client.get("/api/public/tenant-config", headers=headers_unknown)
            self.assertEqual(res_unknown.status_code, 403)

    def test_components_cache_isolated_between_tenants(self):
        self._ensure_tenant_columns_and_seed()
        async def seed_alpha():
            await db_execute(
                "INSERT OR IGNORE INTO components (id, tenant_id, name, category, total_stock, available_stock, created_at) VALUES ('comp-alpha-only', ?, 'Alpha Only', 'Sensors', 10, 10, '2026-01-01')",
                [DEFAULT_TENANT_ID],
            )
        asyncio.run(seed_alpha())

        key = "audit-cache-key-123"
        with patch.dict(os.environ, {"EDGE_TENANT_SIGNING_KEY": key}):
            h_alpha = self._signed_headers(key, "GET", "/api/components", "testcase-ei.vercel.app", "n-cache-a")
            res_a = self.client.get("/api/components", headers=h_alpha)
            self.assertEqual(res_a.status_code, 200)
            ids_a = {c["id"] for c in res_a.json()}
            self.assertIn("comp-alpha-only", ids_a)
            self.assertNotIn("comp-beta-idor", ids_a)

            h_beta = self._signed_headers(key, "GET", "/api/components", "beta.eihub.app", "n-cache-b")
            res_b = self.client.get("/api/components", headers=h_beta)
            self.assertEqual(res_b.status_code, 200)
            ids_b = {c["id"] for c in res_b.json()}
            self.assertIn("comp-beta-idor", ids_b)
            self.assertNotIn("comp-alpha-only", ids_b)

    def test_gap_admin_profiles_isolated_by_tenant(self):
        self._ensure_tenant_columns_and_seed()
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "alpha-admin",
            "email": "admin@kgkite.ac.in",
            "role": "admin",
            "tenant_id": DEFAULT_TENANT_ID,
        }
        res = self.client.get("/api/admin/profiles")
        self.assertEqual(res.status_code, 200)
        ids = {p["id"] for p in res.json()}
        self.assertNotIn("prof-beta-1", ids)

    def test_gap_update_and_delete_component_cross_tenant_idor_blocked(self):
        self._ensure_tenant_columns_and_seed()
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "alpha-admin",
            "email": "admin@kgkite.ac.in",
            "role": "admin",
            "tenant_id": DEFAULT_TENANT_ID,
        }
        res_put = self.client.put("/api/components/comp-beta-idor", json={"name": "Hijacked"})
        self.assertEqual(res_put.status_code, 404)
        res_del = self.client.delete("/api/components/comp-beta-idor")
        self.assertEqual(res_del.status_code, 404)

    def test_requests_write_and_verify_cross_tenant_blocked(self):
        self._ensure_tenant_columns_and_seed()
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "alpha-admin",
            "email": "admin@kgkite.ac.in",
            "role": "admin",
            "tenant_id": DEFAULT_TENANT_ID,
        }
        # Cannot borrow beta component from alpha tenant
        res_sub = self.client.post(
            "/api/requests/submit",
            json={"student_id": "alpha-admin", "component_id": "comp-beta-idor", "quantity": 1},
        )
        self.assertEqual(res_sub.status_code, 404)
        # Cannot approve/reject/return-request/return-process beta request from alpha tenant
        self.assertEqual(self.client.post("/api/requests/req-beta-1/approve", json={}).status_code, 404)
        self.assertEqual(self.client.post("/api/requests/req-beta-1/reject", json={"reason": "x"}).status_code, 404)
        self.assertEqual(self.client.post("/api/requests/req-beta-1/return-request", json={}).status_code, 404)
        self.assertEqual(self.client.post("/api/requests/req-beta-1/return-process", json={}).status_code, 404)
        # Cannot verify beta receipt on alpha tenant
        self.assertEqual(self.client.get("/api/requests/verify/tok_beta_verify_1234567890").status_code, 404)

    def test_profiles_notifications_logs_po_reports_isolated(self):
        self._ensure_tenant_columns_and_seed()
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "alpha-admin",
            "email": "admin@kgkite.ac.in",
            "role": "admin",
            "tenant_id": DEFAULT_TENANT_ID,
        }
        self.assertEqual(self.client.get("/api/profiles/prof-beta-1").status_code, 404)
        self.assertEqual(self.client.put("/api/profiles/prof-beta-1", json={"full_name": "Hack"}).status_code, 404)
        self.assertEqual(self.client.delete("/api/profiles/prof-beta-1").status_code, 404)
        self.assertEqual(self.client.put("/api/purchase-orders/po-beta-1", json={"quantity": 99}).status_code, 404)
        self.assertEqual(self.client.delete("/api/purchase-orders/po-beta-1").status_code, 404)

        notifs = self.client.get("/api/notifications").json()
        self.assertNotIn("notif-beta-1", {n["id"] for n in notifs})

        logs = self.client.get("/api/activity-logs").json()
        self.assertNotIn("log-beta-1", {l["id"] for l in logs})

        csv_res = self.client.get("/api/admin/reports/download-csv?reportType=Inventory%20Report")
        self.assertEqual(csv_res.status_code, 200)
        self.assertNotIn("Beta IDOR", csv_res.text)

    def test_otp_supports_custom_tenant_domain_and_isolates_codes(self):
        self._ensure_tenant_columns_and_seed()
        key = "audit-otp-key-123"
        with patch.dict(os.environ, {"EDGE_TENANT_SIGNING_KEY": key}):
            h_send = self._signed_headers(key, "POST", "/api/auth/otp", "beta.eihub.app", "n-otp-1")
            res_send = self.client.post("/api/auth/otp", json={"email": "new@beta.edu", "code": "654321"}, headers=h_send)
            self.assertEqual(res_send.status_code, 200)

            # Verifying on alpha host must fail (400) because OTP belongs to tenant_beta
            h_alpha_ver = self._signed_headers(key, "POST", "/api/auth/otp/verify", "testcase-ei.vercel.app", "n-otp-2")
            res_alpha = self.client.post("/api/auth/otp/verify", json={"email": "new@beta.edu", "code": "654321"}, headers=h_alpha_ver)
            self.assertEqual(res_alpha.status_code, 400)

            # Verifying on beta host succeeds
            h_beta_ver = self._signed_headers(key, "POST", "/api/auth/otp/verify", "beta.eihub.app", "n-otp-3")
            res_beta = self.client.post("/api/auth/otp/verify", json={"email": "new@beta.edu", "code": "654321"}, headers=h_beta_ver)
            self.assertEqual(res_beta.status_code, 200)

    def test_membership_fails_closed_when_user_lacks_tenant_on_non_default_host(self):
        self._ensure_tenant_columns_and_seed()
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "no-tenant-user",
            "email": "u@beta.edu",
            "role": "admin",
        }
        key = "audit-memb-key-123"
        with patch.dict(os.environ, {"EDGE_TENANT_SIGNING_KEY": key}):
            h_beta = self._signed_headers(key, "GET", "/api/requests", "beta.eihub.app", "n-memb-1")
            res = self.client.get("/api/requests", headers=h_beta)
            self.assertEqual(res.status_code, 403)
