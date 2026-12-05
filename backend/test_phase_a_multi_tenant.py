import asyncio
import os
import sqlite3
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app, db_execute, db_query, get_current_user
from app.tenant import (
    DEFAULT_TENANT_ID,
    AtomicNonceStore,
    D1ClientRegistry,
    TenantContext,
    TenantScopedDB,
    sign_edge_tenant_host,
    verify_edge_tenant_signature,
)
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


class TestPhaseAMultiTenant(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        app.dependency_overrides.clear()

    def tearDown(self):
        app.dependency_overrides.clear()

    def test_migrations_005_006_007_on_isolated_production_backup_copy(self):
        backup_path = os.path.abspath(
            os.path.join(os.path.dirname(__file__), "..", "backups", "eihub-d1-backup-2026-12-04.sql")
        )
        self.assertTrue(os.path.exists(backup_path))

        conn = sqlite3.connect(":memory:")
        try:
            with open(backup_path, "r", encoding="utf-8") as f:
                conn.executescript(f.read())
            apply_001_sqlite(conn)
            apply_002_sqlite(conn)
            apply_003_sqlite(conn)
            apply_004_sqlite(conn)

            applied = apply_phase_a_tenant_migrations_sqlite(conn)
            self.assertEqual(applied, [MIGRATION_005, MIGRATION_006, MIGRATION_007])

            # All 178 profiles, 1 request, and 1 historical password_resets row preserved under default tenant
            prof_cnt = conn.execute(
                "SELECT COUNT(*) FROM profiles WHERE tenant_id = ?", (DEFAULT_TENANT_ID,)
            ).fetchone()[0]
            req_cnt = conn.execute(
                "SELECT COUNT(*) FROM requests WHERE tenant_id = ?", (DEFAULT_TENANT_ID,)
            ).fetchone()[0]
            pw_cnt = conn.execute(
                "SELECT COUNT(*) FROM password_resets WHERE tenant_id = ?", (DEFAULT_TENANT_ID,)
            ).fetchone()[0]
            self.assertEqual(prof_cnt, 178)
            self.assertEqual(req_cnt, 1)
            self.assertEqual(pw_cnt, 1)

            # Same email allowed in a second tenant, duplicate rejected in same tenant
            sample_email = conn.execute("SELECT email FROM profiles WHERE email IS NOT NULL LIMIT 1").fetchone()[0]
            conn.execute(
                "INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active) VALUES ('t2-u1', 'tenant_beta', 'fb-t2-u1', ?, 'Beta User', 'student', 1)",
                (sample_email,),
            )
            with self.assertRaises(sqlite3.IntegrityError):
                conn.execute(
                    "INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active) VALUES ('t1-dup', ?, 'fb-dup', ?, 'Dup', 'student', 1)",
                    (DEFAULT_TENANT_ID, sample_email),
                )
        finally:
            conn.close()

    def test_hmac_edge_signature_key_rotation_and_shared_atomic_nonce_replay(self):
        now = int(time.time())
        key_curr = "test-edge-key-current-32bytes"
        key_prev = "test-edge-key-previous-32bytes"

        # Simulated shared atomic nonce store shared across Instance A and Instance B
        async def run_edge_checks():
            # Clean test nonce if present
            await db_execute("DELETE FROM edge_nonces WHERE nonce IN ('n-1', 'n-rot', 'n-exp')")
            store_instance_a = AtomicNonceStore(db_execute)
            store_instance_b = AtomicNonceStore(db_execute)

            with patch.dict(
                os.environ,
                {"EDGE_TENANT_SIGNING_KEY": key_curr, "EDGE_TENANT_SIGNING_KEY_PREV": key_prev},
            ):
                # 1. Valid signature accepted on Instance A
                sig = sign_edge_tenant_host(key_curr, "GET", "/api/components", "testcase-ei.vercel.app", now, "n-1")
                headers = {
                    "X-Tenant-Host": "testcase-ei.vercel.app",
                    "X-Tenant-Host-Ts": str(now),
                    "X-Tenant-Host-Nonce": "n-1",
                    "X-Tenant-Host-Sig": sig,
                }
                host = await verify_edge_tenant_signature(
                    method="GET", path="/api/components", headers=headers, nonce_store=store_instance_a, now_ts=now
                )
                self.assertEqual(host, "testcase-ei.vercel.app")

                # 2. Replay of exact same nonce on Instance B must fail closed (HTTP 403)
                with self.assertRaises(Exception) as ctx_rep:
                    await verify_edge_tenant_signature(
                        method="GET", path="/api/components", headers=headers, nonce_store=store_instance_b, now_ts=now
                    )
                self.assertEqual(getattr(ctx_rep.exception, "status_code", None), 403)

                # 3. Key rotation: signature signed with PREV key accepted
                sig_prev = sign_edge_tenant_host(key_prev, "GET", "/api/components", "testcase-ei.vercel.app", now, "n-rot")
                host_rot = await verify_edge_tenant_signature(
                    method="GET",
                    path="/api/components",
                    headers={
                        "X-Tenant-Host": "testcase-ei.vercel.app",
                        "X-Tenant-Host-Ts": str(now),
                        "X-Tenant-Host-Nonce": "n-rot",
                        "X-Tenant-Host-Sig": sig_prev,
                    },
                    nonce_store=store_instance_b,
                    now_ts=now,
                )
                self.assertEqual(host_rot, "testcase-ei.vercel.app")

                # 4. Spoofed X-Tenant-ID rejected
                with self.assertRaises(Exception) as ctx_spoof:
                    await verify_edge_tenant_signature(
                        method="GET",
                        path="/api/components",
                        headers={**headers, "X-Tenant-ID": "tenant_beta"},
                        nonce_store=store_instance_a,
                        now_ts=now,
                    )
                self.assertEqual(getattr(ctx_spoof.exception, "status_code", None), 403)

                # 5. Expired timestamp (>30s) rejected
                sig_exp = sign_edge_tenant_host(key_curr, "GET", "/api/components", "testcase-ei.vercel.app", now - 60, "n-exp")
                with self.assertRaises(Exception) as ctx_exp:
                    await verify_edge_tenant_signature(
                        method="GET",
                        path="/api/components",
                        headers={
                            "X-Tenant-Host": "testcase-ei.vercel.app",
                            "X-Tenant-Host-Ts": str(now - 60),
                            "X-Tenant-Host-Nonce": "n-exp",
                            "X-Tenant-Host-Sig": sig_exp,
                        },
                        nonce_store=store_instance_a,
                        now_ts=now,
                    )
                self.assertEqual(getattr(ctx_exp.exception, "status_code", None), 403)

        asyncio.run(run_edge_checks())

    def test_cross_tenant_idor_suspended_tenant_and_registry(self):
        async def seed_tenants():
            try:
                await db_execute(
                    "ALTER TABLE components ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub'"
                )
            except Exception:
                pass
            await db_execute(
                "INSERT OR IGNORE INTO tenants (id, slug, name, status, plan_id, d1_database_id, created_at, updated_at) VALUES ('tenant_beta', 'beta', 'Beta Hub', 'active', 'starter', 'db-beta-123', '2026-01-01', '2026-01-01')"
            )
            await db_execute(
                "INSERT OR IGNORE INTO components (id, tenant_id, name, category, total_stock, available_stock, created_at) VALUES ('comp-beta-1', 'tenant_beta', 'Beta Sensor', 'Sensors', 5, 5, '2026-01-01')"
            )
            await db_execute(
                "INSERT OR IGNORE INTO tenants (id, slug, name, status, plan_id, d1_database_id, created_at, updated_at) VALUES ('tenant_susp', 'susp', 'Suspended Hub', 'suspended', 'starter', NULL, '2026-01-01', '2026-01-01')"
            )
            await db_execute(
                "INSERT OR IGNORE INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, ssl_status, created_at) VALUES ('dom-susp', 'tenant_susp', 'susp.eihub.app', 1, 'tok', '2026-01-01', 'active', '2026-01-01')"
            )

        asyncio.run(seed_tenants())

        # 1. Tenant A components query must NOT include Tenant B's comp-beta-1
        res_comps = self.client.get("/api/components")
        self.assertEqual(res_comps.status_code, 200)
        comp_ids = [c["id"] for c in res_comps.json()]
        self.assertNotIn("comp-beta-1", comp_ids)

        # 2. User belonging to tenant_beta cannot access tenant_kgisl_eihub endpoints
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "beta-user-1",
            "email": "u@beta.edu",
            "role": "admin",
            "tenant_id": "tenant_beta",
        }
        res_idor = self.client.get("/api/requests")
        self.assertEqual(res_idor.status_code, 403)
        res_po = self.client.get("/api/purchase-orders")
        self.assertEqual(res_po.status_code, 403)

        # 3. Spoofed X-Tenant-ID header rejected at middleware
        res_hdr = self.client.get("/api/public/tenant-config", headers={"X-Tenant-ID": "tenant_beta"})
        self.assertEqual(res_hdr.status_code, 403)

        # 4. Suspended tenant blocked via signed edge host
        now = int(time.time())
        key = "test-edge-key-susp"
        sig = sign_edge_tenant_host(key, "GET", "/api/public/tenant-config", "susp.eihub.app", now, "n-susp-1")
        with patch.dict(os.environ, {"EDGE_TENANT_SIGNING_KEY": key}):
            res_susp = self.client.get(
                "/api/public/tenant-config",
                headers={
                    "X-Tenant-Host": "susp.eihub.app",
                    "X-Tenant-Host-Ts": str(now),
                    "X-Tenant-Host-Nonce": "n-susp-1",
                    "X-Tenant-Host-Sig": sig,
                },
            )
        self.assertEqual(res_susp.status_code, 403)

        # 5. TenantScopedDB rejects unscoped SQL
        scoped = TenantScopedDB("tenant_kgisl_eihub", db_query, db_execute)
        with self.assertRaises(RuntimeError):
            asyncio.run(scoped.query("SELECT * FROM components"))

        # 6. D1ClientRegistry routes strictly by server TenantContext
        reg = D1ClientRegistry("default-db-id", lambda db_id: f"client:{db_id}")
        self.assertEqual(reg.get_client_for_tenant(TenantContext("t1", "s1", "active", "h1", None)), "client:default-db-id")
        self.assertEqual(reg.get_client_for_tenant(TenantContext("t2", "s2", "active", "h2", "ent-db-99")), "client:ent-db-99")
