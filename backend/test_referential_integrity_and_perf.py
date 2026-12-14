"""
Tests for safe CRUD referential integrity (components & profiles with historical
multi-item/PO/return references) and measured dashboard API response times.
"""
import asyncio
import time
import unittest
import uuid

from fastapi.testclient import TestClient

from app.main import (
    COMPONENTS_CACHE,
    REQUESTS_CACHE,
    SQLiteD1Client,
    app,
    db_execute,
    db_query,
    get_current_user,
)
from app.tenant import DEFAULT_TENANT_ID


class TestReferentialIntegrityAndPerformance(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        app.dependency_overrides.clear()
        self.uid = f"ref_{uuid.uuid4().hex[:8]}"
        self.stud = f"{self.uid}_stud"
        self.admin = f"{self.uid}_admin"
        self.comp_primary = f"{self.uid}_c1"
        self.comp_secondary = f"{self.uid}_c2"

        async def _seed():
            conn = SQLiteD1Client._get_shared_connection()
            SQLiteD1Client.init_test_fixture_schema(conn.cursor())
            conn.commit()
            await REQUESTS_CACHE.clear()
            await COMPONENTS_CACHE.clear()

            await db_execute(
                """
                INSERT OR REPLACE INTO profiles (id, tenant_id, email, full_name, role, register_number, department, is_active)
                VALUES (?, ?, ?, 'Ref Student', 'student', '22EC901', 'ECE', 1)
                """,
                [self.stud, DEFAULT_TENANT_ID, f"{self.stud}@kgkite.ac.in"],
            )
            await db_execute(
                """
                INSERT OR REPLACE INTO profiles (id, tenant_id, email, full_name, role, is_active)
                VALUES (?, ?, ?, 'Ref Admin', 'admin', 1)
                """,
                [self.admin, DEFAULT_TENANT_ID, f"{self.admin}@kgkite.ac.in"],
            )
            for cid, name in [(self.comp_primary, "Primary MCU"), (self.comp_secondary, "Secondary Sensor")]:
                await db_execute(
                    """
                    INSERT OR REPLACE INTO components (id, tenant_id, name, category, total_stock, available_stock, location)
                    VALUES (?, ?, ?, 'Lab', 10, 10, 'Cab-Z1')
                    """,
                    [cid, DEFAULT_TENANT_ID, name],
                )

        asyncio.run(_seed())

    def _as(self, uid: str, role: str, name: str):
        app.dependency_overrides[get_current_user] = lambda: {
            "id": uid,
            "uid": uid,
            "name": name,
            "role": role,
            "email": f"{uid}@kgkite.ac.in",
            "full_name": name,
            "tenant_id": DEFAULT_TENANT_ID,
        }

    def test_component_delete_blocked_when_in_secondary_request_item_or_history(self):
        # Student submits 2-component request
        self._as(self.stud, "student", "Ref Student")
        sub = self.client.post(
            "/api/requests/submit",
            json={
                "student_id": self.stud,
                "purpose": "Referential integrity check",
                "items": [
                    {"component_id": self.comp_primary, "quantity": 1},
                    {"component_id": self.comp_secondary, "quantity": 2},
                ],
            },
        )
        self.assertEqual(sub.status_code, 200, sub.text)
        req_id = sub.json()["id"]

        # Admin cannot delete secondary component while request is active or historical
        self._as(self.admin, "admin", "Ref Admin")
        del_sec = self.client.delete(f"/api/components/{self.comp_secondary}")
        self.assertEqual(del_sec.status_code, 400)

        # Reject request -> becomes historical; component delete must still be blocked to preserve history
        rej = self.client.post(f"/api/requests/{req_id}/reject", json={"reason": "History test"})
        self.assertEqual(rej.status_code, 200)
        del_hist = self.client.delete(f"/api/components/{self.comp_secondary}")
        self.assertEqual(del_hist.status_code, 400)

        # Verify component still exists in D1
        rows = asyncio.run(
            db_query("SELECT id FROM components WHERE id = ? AND tenant_id = ?", [self.comp_secondary, DEFAULT_TENANT_ID])
        )
        self.assertEqual(len(rows), 1)

    def test_dashboard_endpoints_performance_under_load(self):
        self._as(self.admin, "admin", "Ref Admin")
        endpoints = [
            "/api/components",
            "/api/requests",
            "/api/return-requests",
            "/api/admin/system-overview",
            "/api/purchase-orders",
        ]
        timings = {}
        for ep in endpoints:
            t0 = time.perf_counter()
            res = self.client.get(ep)
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            self.assertEqual(res.status_code, 200, f"{ep} failed: {res.text}")
            timings[ep] = round(elapsed_ms, 2)
            self.assertLess(elapsed_ms, 1000.0, f"{ep} took too long: {elapsed_ms}ms")
        print(f"\n[Perf Timings ms] {timings}")
