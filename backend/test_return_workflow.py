"""
End-to-end return request workflow tests against real SQLite D1-compatible schema.
Covers student return submission, faculty/admin visibility, approval, rejection,
physical restock completion, single stock restoration, IDOR/RBAC enforcement,
and duplicate-action protection.
"""
import asyncio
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


class TestReturnWorkflowEndToEnd(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        app.dependency_overrides.clear()
        self.uid_prefix = f"ret_{uuid.uuid4().hex[:8]}"
        self.stud1 = f"{self.uid_prefix}_stud1"
        self.stud2 = f"{self.uid_prefix}_stud2"
        self.fac1 = f"{self.uid_prefix}_fac1"
        self.admin1 = f"{self.uid_prefix}_admin1"
        self.comp1 = f"{self.uid_prefix}_comp1"
        self.req1 = f"{self.uid_prefix}_req1"
        self.req2 = f"{self.uid_prefix}_req2"

        async def _seed():
            conn = SQLiteD1Client._get_shared_connection()
            SQLiteD1Client.init_test_fixture_schema(conn.cursor())
            conn.commit()
            await REQUESTS_CACHE.clear()
            await COMPONENTS_CACHE.clear()

            await db_execute(
                """
                INSERT OR REPLACE INTO profiles (id, tenant_id, email, full_name, role, register_number, department, is_active)
                VALUES (?, ?, ?, 'Student Alpha', 'student', '22EC101', 'ECE', 1)
                """,
                [self.stud1, DEFAULT_TENANT_ID, f"{self.stud1}@kgkite.ac.in"],
            )
            await db_execute(
                """
                INSERT OR REPLACE INTO profiles (id, tenant_id, email, full_name, role, register_number, department, is_active)
                VALUES (?, ?, ?, 'Student Beta', 'student', '22EC102', 'ECE', 1)
                """,
                [self.stud2, DEFAULT_TENANT_ID, f"{self.stud2}@kgkite.ac.in"],
            )
            await db_execute(
                """
                INSERT OR REPLACE INTO profiles (id, tenant_id, email, full_name, role, is_active)
                VALUES (?, ?, ?, 'Faculty Reviewer', 'faculty', 1)
                """,
                [self.fac1, DEFAULT_TENANT_ID, f"{self.fac1}@kgkite.ac.in"],
            )
            await db_execute(
                """
                INSERT OR REPLACE INTO profiles (id, tenant_id, email, full_name, role, is_active)
                VALUES (?, ?, ?, 'Lab Administrator', 'admin', 1)
                """,
                [self.admin1, DEFAULT_TENANT_ID, f"{self.admin1}@kgkite.ac.in"],
            )
            await db_execute(
                """
                INSERT OR REPLACE INTO components (id, tenant_id, sku, name, category, total_stock, available_stock, borrowed_stock, location, unit_cost)
                VALUES (?, ?, ?, 'Oscilloscope Probe Set', 'Test Equipment', 10, 6, 4, 'Lab A, Shelf 2', 1500.0)
                """,
                [self.comp1, DEFAULT_TENANT_ID, f"SKU-{self.uid_prefix[:6]}", ],
            )
            await db_execute(
                """
                INSERT OR REPLACE INTO requests (
                    id, tenant_id, student_id, component_id, quantity, status, notes,
                    requested_at, reviewed_by, reviewed_at, request_code, verification_token
                )
                VALUES (?, ?, ?, ?, 2, 'approved', 'Project Purpose: Signal Filtering', '2026-10-01T10:00:00Z', ?, '2026-10-01T11:00:00Z', ?, ?)
                """,
                [
                    self.req1,
                    DEFAULT_TENANT_ID,
                    self.stud1,
                    self.comp1,
                    self.fac1,
                    f"REQ-{self.uid_prefix[:6]}A",
                    f"tok_{self.req1}_{uuid.uuid4().hex}",
                ],
            )
            await db_execute(
                """
                INSERT OR REPLACE INTO requests (
                    id, tenant_id, student_id, component_id, quantity, status, notes,
                    requested_at, reviewed_by, reviewed_at, request_code, verification_token
                )
                VALUES (?, ?, ?, ?, 2, 'approved', 'Project Purpose: Power Analysis', '2026-10-02T10:00:00Z', ?, '2026-10-02T11:00:00Z', ?, ?)
                """,
                [
                    self.req2,
                    DEFAULT_TENANT_ID,
                    self.stud2,
                    self.comp1,
                    self.fac1,
                    f"REQ-{self.uid_prefix[:6]}B",
                    f"tok_{self.req2}_{uuid.uuid4().hex}",
                ],
            )

        asyncio.run(_seed())

    def tearDown(self):
        app.dependency_overrides.clear()

        async def _cleanup():
            await REQUESTS_CACHE.clear()
            await COMPONENTS_CACHE.clear()

        asyncio.run(_cleanup())

    def _as(self, uid: str, role: str, name: str):
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": uid,
            "firebase_uid": uid,
            "email": f"{uid}@kgkite.ac.in",
            "name": name,
            "role": role,
            "tenant_id": DEFAULT_TENANT_ID,
        }

    def test_complete_return_lifecycle_rbac_and_stock_consistency(self):
        # 1. Unauthorized student cannot initiate return for another student's loan
        self._as(self.stud1, "student", "Student Alpha")
        unauth_ret = self.client.post(
            f"/api/requests/{self.req2}/return-request",
            json={"condition": "Good Working Condition", "description": "Trying IDOR"},
        )
        self.assertEqual(unauth_ret.status_code, 403)

        # 2. Student submits valid return request -> saved as Pending ('return-requested'), stock MUST NOT increase
        sub_res = self.client.post(
            f"/api/requests/{self.req1}/return-request",
            json={
                "condition": "Minor Wear / Needs Calibration",
                "description": "Probe cables coiled neatly in box",
            },
        )
        self.assertEqual(sub_res.status_code, 200)
        self.assertEqual(sub_res.json()["status"], "return-requested")
        self.assertEqual(sub_res.json()["return_status"], "pending")

        stock_after_submit = asyncio.run(
            db_query("SELECT available_stock FROM components WHERE id = ?", [self.comp1])
        )[0]["available_stock"]
        self.assertEqual(stock_after_submit, 6, "Stock must NOT increase upon submitting return request")

        # 3. Student views own requests & return requests -> only sees own req1 (never stud2's req2)
        stud_reqs = self.client.get("/api/requests").json()
        self.assertTrue(any(r["id"] == self.req1 and r["status"] == "return-requested" for r in stud_reqs))
        self.assertFalse(any(r["id"] == self.req2 for r in stud_reqs))

        stud_returns = self.client.get("/api/return-requests").json()["items"]
        self.assertEqual([r["id"] for r in stud_returns], [self.req1])
        self.assertEqual(stud_returns[0]["return_condition"], "Minor Wear / Needs Calibration")
        self.assertEqual(stud_returns[0]["return_description"], "Probe cables coiled neatly in box")

        # 4. Student cannot approve, reject, or restock their own return request
        self.assertEqual(self.client.post(f"/api/requests/{self.req1}/return-approve", json={}).status_code, 403)
        self.assertEqual(self.client.post(f"/api/requests/{self.req1}/return-reject", json={"remarks": "x"}).status_code, 403)
        self.assertEqual(self.client.post(f"/api/requests/{self.req1}/return-process", json={"notes": "x"}).status_code, 403)

        # 5. Faculty opens /api/requests and /api/return-requests -> Student return request visible with full metadata
        self._as(self.fac1, "faculty", "Faculty Reviewer")
        fac_returns = self.client.get("/api/return-requests?status=pending").json()["items"]
        match_fac = next((r for r in fac_returns if r["id"] == self.req1), None)
        self.assertIsNotNone(match_fac)
        self.assertEqual(match_fac["student_name"], "Student Alpha")
        self.assertEqual(match_fac["student_register_no"], "22EC101")
        self.assertEqual(match_fac["component_name"], "Oscilloscope Probe Set")
        self.assertEqual(match_fac["quantity"], 2)
        self.assertEqual(match_fac["return_status"], "pending")

        # 6. Admin opens /api/return-requests -> Visible regardless of faculty assignment + search works
        self._as(self.admin1, "admin", "Lab Administrator")
        admin_returns = self.client.get(f"/api/return-requests?search={self.uid_prefix}").json()["items"]
        self.assertTrue(any(r["id"] == self.req1 and r["return_status"] == "pending" for r in admin_returns))

        # 7. Faculty approves return request -> status transitions to return-approved WITHOUT increasing stock yet
        self._as(self.fac1, "faculty", "Faculty Reviewer")
        appr_res = self.client.post(
            f"/api/requests/{self.req1}/return-approve",
            json={"remarks": "Drop at ECE Lab Bench 3 for inspection"},
        )
        self.assertEqual(appr_res.status_code, 200)
        self.assertEqual(appr_res.json()["status"], "return-approved")

        # Duplicate approve must fail
        dup_appr = self.client.post(f"/api/requests/{self.req1}/return-approve", json={"remarks": "Again"})
        self.assertEqual(dup_appr.status_code, 400)

        stock_after_approve = asyncio.run(
            db_query("SELECT available_stock FROM components WHERE id = ?", [self.comp1])
        )[0]["available_stock"]
        self.assertEqual(stock_after_approve, 6, "Stock must NOT increase until physical completion")

        # 8. Admin rejects stud2's return request -> status transitions to return-rejected, stock unchanged, remarks saved
        self._as(self.stud2, "student", "Student Beta")
        self.assertEqual(
            self.client.post(
                f"/api/requests/{self.req2}/return-request",
                json={"condition": "Good Working Condition", "description": "Box ready"},
            ).status_code,
            200,
        )
        self._as(self.admin1, "admin", "Lab Administrator")
        rej_res = self.client.post(
            f"/api/requests/{self.req2}/return-reject",
            json={"remarks": "Missing BNC coaxial adapter"},
        )
        self.assertEqual(rej_res.status_code, 200)
        self.assertEqual(rej_res.json()["status"], "return-rejected")

        admin_rejected = self.client.get("/api/return-requests?status=rejected").json()["items"]
        rej_row = next((r for r in admin_rejected if r["id"] == self.req2), None)
        self.assertIsNotNone(rej_row)
        self.assertEqual(rej_row["return_remarks"], "Missing BNC coaxial adapter")

        # Cannot restock a rejected return without student resubmission
        self.assertEqual(
            self.client.post(f"/api/requests/{self.req2}/return-process", json={"notes": "Force"}).status_code,
            400,
        )

        # 9. Faculty completes physical inspection for req1 -> status = returned, available_stock increases ONCE (6 -> 8)
        self._as(self.fac1, "faculty", "Faculty Reviewer")
        comp_res = self.client.post(
            f"/api/requests/{self.req1}/return-process",
            json={
                "condition": "Good Working Condition - Restocked to Cabinet",
                "remarks": "All probes intact",
            },
        )
        self.assertEqual(comp_res.status_code, 200)
        self.assertEqual(comp_res.json()["status"], "returned")

        stock_after_complete = asyncio.run(
            db_query("SELECT available_stock FROM components WHERE id = ?", [self.comp1])
        )[0]["available_stock"]
        self.assertEqual(stock_after_complete, 8)

        # Duplicate completion must be rejected with HTTP 400 and NO duplicate stock increase
        dup_comp = self.client.post(
            f"/api/requests/{self.req1}/return-process",
            json={"notes": "Duplicate attempt"},
        )
        self.assertEqual(dup_comp.status_code, 400)

        stock_after_dup = asyncio.run(
            db_query("SELECT available_stock FROM components WHERE id = ?", [self.comp1])
        )[0]["available_stock"]
        self.assertEqual(stock_after_dup, 8)

        # Admin completed filter shows completed req1 with faculty remarks
        self._as(self.admin1, "admin", "Lab Administrator")
        admin_completed = self.client.get("/api/return-requests?status=completed").json()["items"]
        comp_row = next((r for r in admin_completed if r["id"] == self.req1), None)
        self.assertIsNotNone(comp_row)
        self.assertEqual(comp_row["return_remarks"], "All probes intact")


if __name__ == "__main__":
    unittest.main()
