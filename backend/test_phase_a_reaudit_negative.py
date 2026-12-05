import asyncio
import os
import time
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app.main import app, db_execute, db_query, get_current_user
from app.tenant import (
    DEFAULT_TENANT_ID,
    AtomicNonceStore,
    TenantScopedDB,
    sign_edge_tenant_host,
    verify_edge_tenant_signature,
)


class TestPhaseAReauditNegative(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        app.dependency_overrides.clear()

    def tearDown(self):
        app.dependency_overrides.clear()

    def _signed_headers(self, key: str, method: str, path: str, host: str, nonce: str) -> dict:
        ts = int(time.time())
        sig = sign_edge_tenant_host(key, method, path, host, ts, nonce)
        return {
            "X-Tenant-Host": host,
            "X-Tenant-Host-Ts": str(ts),
            "X-Tenant-Host-Nonce": nonce,
            "X-Tenant-Host-Sig": sig,
        }

    def test_concurrent_nonce_replay_across_instances_only_one_succeeds(self):
        async def run_concurrent():
            await db_execute("DELETE FROM edge_nonces WHERE nonce = 'n-conc-1'")
            store_a = AtomicNonceStore(db_execute)
            store_b = AtomicNonceStore(db_execute)
            now = int(time.time())
            results = await asyncio.gather(
                *[
                    (store_a if i % 2 == 0 else store_b).consume_nonce("n-conc-1", "testcase-ei.vercel.app", now_ts=now)
                    for i in range(10)
                ]
            )
            return results

        results = asyncio.run(run_concurrent())
        self.assertEqual(sum(1 for r in results if r is True), 1)
        self.assertEqual(sum(1 for r in results if r is False), 9)

    def test_malformed_hmac_headers_rejected(self):
        key = "reaudit-key-123"
        with patch.dict(os.environ, {"EDGE_TENANT_SIGNING_KEY": key}):
            with self.assertRaises(Exception) as ctx1:
                asyncio.run(
                    verify_edge_tenant_signature(
                        method="GET",
                        path="/api/components",
                        headers={
                            "X-Tenant-Host": "testcase-ei.vercel.app",
                            "X-Tenant-Host-Ts": "not-an-int",
                            "X-Tenant-Host-Nonce": "n-mal-1",
                            "X-Tenant-Host-Sig": "deadbeef",
                        },
                        nonce_store=AtomicNonceStore(db_execute),
                    )
                )
            self.assertEqual(getattr(ctx1.exception, "status_code", None), 403)

            with self.assertRaises(Exception) as ctx2:
                asyncio.run(
                    verify_edge_tenant_signature(
                        method="GET",
                        path="/api/components",
                        headers={"X-Tenant-Slug": "beta"},
                        nonce_store=AtomicNonceStore(db_execute),
                    )
                )
            self.assertEqual(getattr(ctx2.exception, "status_code", None), 403)

    def test_reaudit_import_data_and_purchases_wrappers_enforce_membership(self):
        async def seed():
            await db_execute(
                "INSERT OR IGNORE INTO tenants (id, slug, name, status, plan_id, d1_database_id, created_at, updated_at) VALUES (?, 'kgisl', 'KGISL EI HUB', 'active', 'starter', NULL, '2026-01-01', '2026-01-01')",
                [DEFAULT_TENANT_ID],
            )
            await db_execute(
                "INSERT OR IGNORE INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, ssl_status, created_at) VALUES ('dom_kgisl_prod', ?, 'testcase-ei.vercel.app', 1, 'tok-a', '2026-01-01', 'active', '2026-01-01')",
                [DEFAULT_TENANT_ID],
            )

        asyncio.run(seed())
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "beta-admin-1",
            "email": "admin@beta.edu",
            "role": "admin",
            "tenant_id": "tenant_beta",
        }
        key = "reaudit-imp-key"
        with patch.dict(os.environ, {"EDGE_TENANT_SIGNING_KEY": key}):
            for path, payload in (
                ("/api/imports/components/verify", {"rows": []}),
                ("/api/imports/components/commit", {"rows": []}),
                ("/api/imports/purchase/verify", {"metadata": {}, "line_items": []}),
                ("/api/imports/purchase/confirm", {"metadata": {}, "line_items": []}),
                ("/api/purchases/import/confirm", {"metadata": {}, "line_items": []}),
            ):
                hdrs = self._signed_headers(key, "POST", path, "testcase-ei.vercel.app", f"n-{path}")
                res = self.client.post(path, json=payload, headers=hdrs)
                self.assertEqual(res.status_code, 403, f"Expected 403 for {path}, got {res.status_code}")

    def test_reaudit_cron_reminders_isolated_between_two_tenants(self):
        async def seed_and_check():
            await db_execute(
                "CREATE TABLE IF NOT EXISTS reminder_logs (id VARCHAR(255) PRIMARY KEY, tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub', student_id VARCHAR(255), reminder_date VARCHAR(255), reminder_type VARCHAR(255))"
            )
            for tbl in ("components", "profiles", "requests", "notifications", "reminder_logs"):
                cols = {r["name"] for r in await db_query(f"PRAGMA table_info({tbl})")}
                if "tenant_id" not in cols:
                    await db_execute(f"ALTER TABLE {tbl} ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub'")
            await db_execute("DELETE FROM reminder_logs WHERE student_id IN ('stud-cron-a', 'stud-cron-b')")
            await db_execute("DELETE FROM notifications WHERE user_id IN ('stud-cron-a', 'stud-cron-b')")
            await db_execute(
                "INSERT OR IGNORE INTO profiles (id, tenant_id, email, full_name, role, is_active) VALUES ('stud-cron-a', ?, 'crona@kgkite.ac.in', 'Cron Alpha', 'student', 1)",
                [DEFAULT_TENANT_ID],
            )
            await db_execute(
                "INSERT OR IGNORE INTO profiles (id, tenant_id, email, full_name, role, is_active) VALUES ('stud-cron-b', 'tenant_beta', 'cronb@beta.edu', 'Cron Beta', 'student', 1)"
            )
            await db_execute(
                "INSERT OR IGNORE INTO components (id, tenant_id, name, category, total_stock, available_stock, created_at) VALUES ('comp-cron-a', ?, 'Alpha Motor', 'Motors', 5, 4, '2026-01-01')",
                [DEFAULT_TENANT_ID],
            )
            await db_execute(
                "INSERT OR IGNORE INTO components (id, tenant_id, name, category, total_stock, available_stock, created_at) VALUES ('comp-cron-b', 'tenant_beta', 'Beta Motor', 'Motors', 5, 4, '2026-01-01')"
            )
            req_dt = (datetime.now(timezone.utc) - timedelta(days=10)).isoformat()
            due_dt = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()
            await db_execute(
                "INSERT OR REPLACE INTO requests (id, tenant_id, student_id, component_id, quantity, status, notes, requested_at, returned_at) VALUES ('req-cron-a', ?, 'stud-cron-a', 'comp-cron-a', 1, 'approved', ?, ?, NULL)",
                [DEFAULT_TENANT_ID, f"To Date: {due_dt[:10]}", req_dt],
            )
            await db_execute(
                "INSERT OR REPLACE INTO requests (id, tenant_id, student_id, component_id, quantity, status, notes, requested_at, returned_at) VALUES ('req-cron-b', 'tenant_beta', 'stud-cron-b', 'comp-cron-b', 1, 'approved', ?, ?, NULL)",
                [f"To Date: {due_dt[:10]}", req_dt],
            )

        asyncio.run(seed_and_check())
        with patch.dict(os.environ, {"CRON_SECRET": "cron-test-sec"}), \
             patch("app.services.email_service.send_brevo_email", new=AsyncMock(return_value=True)):
            res = self.client.post("/api/cron/check-reminders", headers={"Authorization": "Bearer cron-test-sec"})
            self.assertEqual(res.status_code, 200)

        notif_a = asyncio.run(db_query("SELECT tenant_id FROM notifications WHERE user_id = 'stud-cron-a'"))
        notif_b = asyncio.run(db_query("SELECT tenant_id FROM notifications WHERE user_id = 'stud-cron-b'"))
        log_a = asyncio.run(db_query("SELECT tenant_id FROM reminder_logs WHERE student_id = 'stud-cron-a'"))
        log_b = asyncio.run(db_query("SELECT tenant_id FROM reminder_logs WHERE student_id = 'stud-cron-b'"))
        self.assertEqual(notif_a[0]["tenant_id"], DEFAULT_TENANT_ID)
        self.assertEqual(notif_b[0]["tenant_id"], "tenant_beta")
        self.assertEqual(log_a[0]["tenant_id"], DEFAULT_TENANT_ID)
        self.assertEqual(log_b[0]["tenant_id"], "tenant_beta")

    def test_reaudit_tenant_scoped_db_rejects_comments_strings_ctes_and_inserts(self):
        scoped = TenantScopedDB("tenant_kgisl_eihub", db_query, db_execute)
        bypass_attempts = [
            "SELECT * FROM components -- tenant_id",
            "SELECT * FROM components /* tenant_id = ? */",
            "SELECT 'tenant_id' FROM components",
            "SELECT tenant_id FROM components",
            "WITH cte AS (SELECT * FROM components) SELECT * FROM cte -- tenant_id",
            "INSERT INTO components (id, name) VALUES ('1', 'x')",
        ]
        for bad_sql in bypass_attempts:
            with self.assertRaises(RuntimeError, msg=f"Bypass succeeded for: {bad_sql}"):
                asyncio.run(scoped.query(bad_sql))

        # Valid tenant-scoped SQL still succeeds
        rows = asyncio.run(scoped.query("SELECT id FROM components WHERE tenant_id = ? LIMIT 1", [DEFAULT_TENANT_ID]))
        self.assertIsInstance(rows, list)

    def test_reaudit_paginated_requests_and_retry_sync_isolated(self):
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "alpha-admin",
            "email": "admin@kgkite.ac.in",
            "role": "admin",
            "tenant_id": DEFAULT_TENANT_ID,
        }
        # Paginated /api/requests must scope by tenant_id
        res_reqs = self.client.get("/api/requests?page=1&limit=20")
        self.assertEqual(res_reqs.status_code, 200)
        self.assertNotIn("req-cron-b", {r["id"] for r in res_reqs.json()})

        # retry-sync on beta profile from alpha tenant must 404
        res_retry = self.client.post("/api/profiles/stud-cron-b/retry-sync")
        self.assertEqual(res_retry.status_code, 404)
