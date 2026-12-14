"""
Tests for centralized Department & Academic Year management, RBAC (Admin/Faculty vs Student),
duplicate prevention, rename propagation, safe deactivation, delete protection, and profile validation.
"""
import asyncio
import unittest
import uuid

from fastapi.testclient import TestClient

from app.main import SQLiteD1Client, app, db_execute, db_query, get_current_user
from app.tenant import DEFAULT_TENANT_ID


class TestDepartmentsAndAcademicYears(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        app.dependency_overrides.clear()
        self.uid = f"acad_{uuid.uuid4().hex[:8]}"
        self.admin = f"{self.uid}_admin"
        self.faculty = f"{self.uid}_fac"
        self.student = f"{self.uid}_stud"

        async def _seed():
            conn = SQLiteD1Client._get_shared_connection()
            SQLiteD1Client.init_test_fixture_schema(conn.cursor())
            conn.commit()
            for uid, role, name in [
                (self.admin, "admin", "Acad Admin"),
                (self.faculty, "faculty", "Acad Faculty"),
                (self.student, "student", "Acad Student"),
            ]:
                await db_execute(
                    """
                    INSERT OR REPLACE INTO profiles (id, tenant_id, email, full_name, role, is_active)
                    VALUES (?, ?, ?, ?, ?, 1)
                    """,
                    [uid, DEFAULT_TENANT_ID, f"{uid}@kgkite.ac.in", name, role],
                )

        asyncio.run(_seed())

    def _as(self, uid: str, role: str, name: str):
        app.dependency_overrides[get_current_user] = lambda: {
            "id": uid,
            "uid": uid,
            "firebase_uid": uid,
            "name": name,
            "role": role,
            "email": f"{uid}@kgkite.ac.in",
            "email_verified": True,
            "full_name": name,
            "tenant_id": DEFAULT_TENANT_ID,
        }

    def test_department_and_year_full_lifecycle_and_rbac(self):
        # 1. Student cannot access management endpoints (403)
        self._as(self.student, "student", "Acad Student")
        self.assertEqual(self.client.get("/api/departments").status_code, 403)
        self.assertEqual(self.client.post("/api/departments", json={"name": "BioTech"}).status_code, 403)
        self.assertEqual(self.client.get("/api/academic-years").status_code, 403)
        self.assertEqual(self.client.post("/api/academic-years", json={"name": "5th Year"}).status_code, 403)

        # 2. Faculty & Admin can add new department; duplicate (case-insensitive) rejected 409
        self._as(self.faculty, "faculty", "Acad Faculty")
        dept_name = f"Biomedical {self.uid}"
        c_res = self.client.post("/api/departments", json={"name": dept_name})
        self.assertEqual(c_res.status_code, 200, c_res.text)
        dept_id = c_res.json()["id"]

        dup_res = self.client.post("/api/departments", json={"name": dept_name.upper()})
        self.assertEqual(dup_res.status_code, 409)

        # 3. Public registration options include the active department
        pub1 = self.client.get("/api/public/academic-options")
        self.assertEqual(pub1.status_code, 200)
        self.assertTrue(any(d["id"] == dept_id for d in pub1.json()["departments"]))

        # 4. Admin creates academic year
        self._as(self.admin, "admin", "Acad Admin")
        yr_name = f"5th Year {self.uid}"
        y_res = self.client.post("/api/academic-years", json={"name": yr_name})
        self.assertEqual(y_res.status_code, 200, y_res.text)
        yr_id = y_res.json()["id"]

        # 5. Invalid department_id or academic_year_id is rejected (400)
        bad_prof = self.client.put(
            f"/api/profiles/{self.student}",
            json={"department_id": "dept-does-not-exist"},
        )
        self.assertEqual(bad_prof.status_code, 400)

        # 6. Student registration (/api/profiles/sync) & Admin update persist department_id + academic_year_id in DB
        self._as(self.student, "student", "Acad Student")
        sync_res = self.client.post(
            "/api/profiles/sync",
            json={
                "email": f"{self.student}@kgkite.ac.in",
                "full_name": "Acad Student",
                "role": "student",
                "department_id": dept_id,
                "academic_year_id": yr_id,
            },
        )
        self.assertEqual(sync_res.status_code, 200, sync_res.text)
        rows_sync = asyncio.run(
            db_query("SELECT department, department_id, year_of_study, academic_year_id FROM profiles WHERE id = ?", [self.student])
        )
        self.assertEqual(rows_sync[0]["department_id"], dept_id)
        self.assertEqual(rows_sync[0]["academic_year_id"], yr_id)

        # Student count reflects actual DB records
        self._as(self.admin, "admin", "Acad Admin")
        depts_list = self.client.get("/api/departments").json()
        dept_entry = next(d for d in depts_list if d["id"] == dept_id)
        self.assertEqual(dept_entry["student_count"], 1)

        # 7. Delete protected when referenced by student
        self.assertEqual(self.client.delete(f"/api/departments/{dept_id}").status_code, 400)
        self.assertEqual(self.client.delete(f"/api/academic-years/{yr_id}").status_code, 400)

        # 8. Rename department & year -> student profile reflects new name
        new_dept_name = f"Biomedical Engg {self.uid}"
        new_yr_name = f"5th Yr {self.uid}"
        self.assertEqual(self.client.put(f"/api/departments/{dept_id}", json={"name": new_dept_name}).status_code, 200)
        self.assertEqual(self.client.put(f"/api/academic-years/{yr_id}", json={"name": new_yr_name}).status_code, 200)

        rows = asyncio.run(
            db_query("SELECT department, department_id, year_of_study, academic_year_id FROM profiles WHERE id = ?", [self.student])
        )
        self.assertEqual(rows[0]["department"], new_dept_name)
        self.assertEqual(rows[0]["department_id"], dept_id)
        self.assertEqual(rows[0]["year_of_study"], new_yr_name)
        self.assertEqual(rows[0]["academic_year_id"], yr_id)

        # 9. Deactivate department & year -> hidden from public registration options, student unaffected, cannot assign inactive to new student
        self.assertEqual(self.client.put(f"/api/departments/{dept_id}", json={"is_active": False}).status_code, 200)
        self.assertEqual(self.client.put(f"/api/academic-years/{yr_id}", json={"is_active": False}).status_code, 200)

        pub2 = self.client.get("/api/public/academic-options")
        self.assertFalse(any(d["id"] == dept_id for d in pub2.json()["departments"]))
        self.assertFalse(any(y["id"] == yr_id for y in pub2.json()["academic_years"]))

        new_stud = f"{self.uid}_stud2"
        self._as(new_stud, "student", "New Student")
        inactive_assign = self.client.post(
            "/api/profiles/sync",
            json={
                "email": f"{new_stud}@kgkite.ac.in",
                "full_name": "New Student",
                "role": "student",
                "department_id": dept_id,
            },
        )
        self.assertEqual(inactive_assign.status_code, 400)

        rows_after = asyncio.run(
            db_query("SELECT department, year_of_study FROM profiles WHERE id = ?", [self.student])
        )
        self.assertEqual(rows_after[0]["department"], new_dept_name)
        self.assertEqual(rows_after[0]["year_of_study"], new_yr_name)
