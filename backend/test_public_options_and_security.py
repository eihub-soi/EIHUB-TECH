"""
Security and tenant-isolation tests for /api/public/academic-options,
/api/requests, and /api/notifications.
"""
import asyncio
import unittest
import uuid

from fastapi.testclient import TestClient

from app.main import SQLiteD1Client, app, db_execute, get_current_user
from app.tenant import DEFAULT_TENANT_ID


class TestPublicAcademicOptionsAndSyncSecurity(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        app.dependency_overrides.clear()
        self.uid = f"sec_{uuid.uuid4().hex[:8]}"
        self.stud = f"{self.uid}_stud"
        self.other_tenant_dept = f"dept_other_{self.uid}"

        async def _seed():
            conn = SQLiteD1Client._get_shared_connection()
            SQLiteD1Client.init_test_fixture_schema(conn.cursor())
            conn.commit()
            await db_execute(
                """
                INSERT OR REPLACE INTO profiles (id, tenant_id, email, full_name, role, is_active)
                VALUES (?, ?, ?, 'Sec Student', 'student', 1)
                """,
                [self.stud, DEFAULT_TENANT_ID, f"{self.stud}@kgkite.ac.in"],
            )
            await db_execute(
                """
                INSERT OR REPLACE INTO departments (id, tenant_id, name, normalized_name, is_active)
                VALUES (?, 'tenant_other_lab', 'Other Tenant Dept', 'other tenant dept', 1)
                """,
                [self.other_tenant_dept],
            )

        asyncio.run(_seed())

    def test_public_academic_options_unauthenticated_and_tenant_scoped(self):
        res = self.client.get("/api/public/academic-options")
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertGreaterEqual(len(body["departments"]), 1)
        self.assertGreaterEqual(len(body["academic_years"]), 1)
        # Cross-tenant department must NEVER appear
        self.assertFalse(any(d["id"] == self.other_tenant_dept for d in body["departments"]))

    def test_protected_requests_and_notifications_require_auth(self):
        self.assertEqual(self.client.get("/api/requests").status_code, 401)
        self.assertEqual(self.client.get("/api/notifications").status_code, 401)

    def test_invalid_bearer_token_rejected(self):
        headers = {"Authorization": "Bearer invalid.jwt.token"}
        self.assertEqual(self.client.get("/api/requests", headers=headers).status_code, 401)
        self.assertEqual(self.client.get("/api/notifications", headers=headers).status_code, 401)

    def test_authenticated_student_sync_endpoints_succeed(self):
        app.dependency_overrides[get_current_user] = lambda: {
            "id": self.stud,
            "uid": self.stud,
            "role": "student",
            "email": f"{self.stud}@kgkite.ac.in",
            "full_name": "Sec Student",
            "tenant_id": DEFAULT_TENANT_ID,
        }
        r1 = self.client.get("/api/requests")
        r2 = self.client.get("/api/notifications")
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r2.status_code, 200)
