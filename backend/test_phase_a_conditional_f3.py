import asyncio
import unittest

from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.main import _claim_and_run_deletion_job, app, db_execute, db_query, get_current_user
from app.tenant import DEFAULT_TENANT_ID, TenantScopedDB


class TestPhaseAConditionalF3(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        app.dependency_overrides.clear()

    def tearDown(self):
        app.dependency_overrides.clear()

    def test_f3_01_adversarial_sql_bypasses_all_blocked(self):
        scoped = TenantScopedDB(DEFAULT_TENANT_ID, db_query, db_execute)
        attacks = [
            "SELECT * FROM components -- tenant_id",
            "SELECT * FROM components /* tenant_id = ? */",
            "SELECT 'tenant_id' FROM components",
            "SELECT tenant_id FROM components",
            "SELECT * FROM components WHERE tenant_id = ? UNION SELECT * FROM profiles",
            "SELECT * FROM components WHERE tenant_id = ? UNION ALL SELECT * FROM profiles",
            "SELECT * FROM components WHERE tenant_id = ?; DELETE FROM profiles",
            "SELECT * FROM components WHERE 1=1 OR tenant_id = ?",
            "SELECT * FROM components WHERE 1=1 AND (a = 1 OR tenant_id = ?)",
            "WITH cte AS (SELECT * FROM components) SELECT * FROM cte WHERE tenant_id = ?",
            "SELECT * FROM components WHERE id IN (SELECT id FROM profiles) AND tenant_id = ?",
            "INSERT INTO components (id, name) VALUES ('1', 'x')",
            "INSERT INTO components (id, tenant_id, name) SELECT id, 't1', name FROM profiles",
            "UPDATE components SET name = 'x' FROM profiles WHERE components.tenant_id = ?",
            "DELETE FROM components WHERE id IN (SELECT id FROM requests) AND tenant_id = ?",
            "SELECT * FROM components WHERE tenant_id = tenant_id",
            "SELECT * FROM components WHERE tenant_id IS NOT NULL",
        ]
        for bad_sql in attacks:
            with self.assertRaises(RuntimeError, msg=f"Attack bypassed guard: {bad_sql}"):
                asyncio.run(scoped.query(bad_sql))

        # Valid tenant-scoped SQL with OR inside ANDed subquery/group still works
        rows = asyncio.run(
            scoped.query(
                "SELECT id FROM components WHERE tenant_id = ? AND (category = ? OR category = ?) LIMIT 1",
                [DEFAULT_TENANT_ID, "Sensors", "General"],
            )
        )
        self.assertIsInstance(rows, list)

    def test_f3_04_concurrent_cross_tenant_deletion_job_rejected(self):
        async def seed_job():
            cols = {r["name"] for r in await db_query("PRAGMA table_info(account_deletion_jobs)")}
            if "tenant_id" not in cols:
                await db_execute("ALTER TABLE account_deletion_jobs ADD COLUMN tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub'")
            await db_execute(
                "INSERT OR REPLACE INTO account_deletion_jobs (op_id, tenant_id, profile_id, firebase_uid, deletion_mode, status, attempts, max_attempts, created_at, updated_at) VALUES ('op-beta-conc', 'tenant_beta', 'prof-beta-1', '', 'deactivate', 'pending', 0, 5, '2026-01-01', '2026-01-01')"
            )

        asyncio.run(seed_job())

        async def attempt_cross_tenant_claims():
            async def claim_as_alpha():
                try:
                    await _claim_and_run_deletion_job("op-beta-conc", ignore_backoff=True, tenant_id=DEFAULT_TENANT_ID)
                    return "ok"
                except HTTPException as exc:
                    return exc.status_code

            return await asyncio.gather(*[claim_as_alpha() for _ in range(5)])

        codes = asyncio.run(attempt_cross_tenant_claims())
        self.assertTrue(all(c == 404 for c in codes), f"Expected all 404, got {codes}")

        # Also verify API route rejects cross-tenant retry
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "alpha-admin",
            "email": "admin@kgkite.ac.in",
            "role": "admin",
            "tenant_id": DEFAULT_TENANT_ID,
        }
        res = self.client.post("/api/account-deletions/op-beta-conc/retry")
        self.assertEqual(res.status_code, 404)
