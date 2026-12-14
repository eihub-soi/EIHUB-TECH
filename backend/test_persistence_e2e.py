"""
Comprehensive D1/SQLite permanent persistence verification tests covering:
- Components: create, edit (preserving id/created_at, updating location/cabinet/shelf/sku/unit_cost), atomic stock_delta restock, delete protection & deletion
- Purchase Orders: create (including custom component auto-creation), edit (stock delta reconciliation), delete (stock rollback)
- System Settings: GET/PUT persistence, RBAC (admin write, faculty read, student denied), validation
- Profiles: PUT edit persistence across fresh reads
- Notifications & Activity Logs: database-only source of truth (no silent in-memory fallback)
"""
import asyncio
import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__))))

from fastapi.testclient import TestClient

from app.main import (
    COMPONENTS_CACHE,
    REQUESTS_CACHE,
    USER_PROFILE_CACHE,
    SQLiteD1Client,
    app,
    db_execute,
    db_query,
    get_current_user,
    in_memory_activity_logs,
    in_memory_notifications,
)
from app.tenant import DEFAULT_TENANT_ID


class TestPermanentPersistence(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        app.dependency_overrides.clear()
        self.admin_user = {
            "uid": "adm-pers-1",
            "firebase_uid": "adm-pers-1",
            "email": "adm-pers-1@kgkite.ac.in",
            "name": "Persistence Admin",
            "role": "admin",
            "tenant_id": DEFAULT_TENANT_ID,
            "email_verified": True,
        }
        self.faculty_user = {
            "uid": "fac-pers-1",
            "firebase_uid": "fac-pers-1",
            "email": "fac-pers-1@kgkite.ac.in",
            "name": "Persistence Faculty",
            "role": "faculty",
            "tenant_id": DEFAULT_TENANT_ID,
            "email_verified": True,
        }
        self.student_user = {
            "uid": "stu-pers-1",
            "firebase_uid": "stu-pers-1",
            "email": "stu-pers-1@kgkite.ac.in",
            "name": "Persistence Student",
            "role": "student",
            "tenant_id": DEFAULT_TENANT_ID,
            "email_verified": True,
        }

        async def _reset():
            conn = SQLiteD1Client._get_shared_connection()
            cur = conn.cursor()
            SQLiteD1Client.init_test_fixture_schema(cur)
            conn.commit()
            cur.close()
            await COMPONENTS_CACHE.clear()
            await REQUESTS_CACHE.clear()
            await USER_PROFILE_CACHE.clear()
            await db_execute("DELETE FROM purchase_orders WHERE tenant_id = ?", [DEFAULT_TENANT_ID])
            await db_execute("DELETE FROM requests WHERE tenant_id = ?", [DEFAULT_TENANT_ID])
            await db_execute("DELETE FROM components WHERE tenant_id = ?", [DEFAULT_TENANT_ID])
            await db_execute("DELETE FROM notifications WHERE tenant_id = ?", [DEFAULT_TENANT_ID])
            await db_execute("DELETE FROM audit_logs WHERE tenant_id = ?", [DEFAULT_TENANT_ID])
            await db_execute("DELETE FROM platform_settings WHERE key = ?", [f"lab_settings:{DEFAULT_TENANT_ID}"])
            await db_execute(
                """
                INSERT OR REPLACE INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, department, phone, register_number, is_active, created_at, updated_at)
                VALUES
                  ('adm-pers-1', ?, 'adm-pers-1', 'adm-pers-1@kgkite.ac.in', 'Persistence Admin', 'admin', 'EIE', '9999900001', NULL, 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
                  ('fac-pers-1', ?, 'fac-pers-1', 'fac-pers-1@kgkite.ac.in', 'Persistence Faculty', 'faculty', 'EIE', '9999900002', NULL, 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
                  ('stu-pers-1', ?, 'stu-pers-1', 'stu-pers-1@kgkite.ac.in', 'Persistence Student', 'student', 'EIE', '9999900003', '711722106011', 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')
                """,
                [DEFAULT_TENANT_ID, DEFAULT_TENANT_ID, DEFAULT_TENANT_ID],
            )

        asyncio.run(_reset())

    def tearDown(self):
        app.dependency_overrides.clear()

    def _as(self, user_dict):
        app.dependency_overrides[get_current_user] = lambda: user_dict

    def test_component_create_edit_restock_delete_persistence(self):
        self._as(self.admin_user)

        # 1. Create component with cabinet/shelf/sku/unit_cost
        create_res = self.client.post(
            "/api/components",
            json={
                "name": "ESP32-S3 DevKit",
                "category": "Microcontrollers",
                "sku": "MCU-S3-01",
                "description": "WiFi + BLE5 board",
                "total_stock": 12,
                "cabinet": "Lab C",
                "shelf": "Rack 4",
                "unit_cost": 450.5,
            },
        )
        self.assertEqual(create_res.status_code, 200, create_res.text)
        created = create_res.json()
        comp_id = created["id"]
        self.assertEqual(created["cabinet"], "Lab C")
        self.assertEqual(created["shelf"], "Rack 4")
        self.assertEqual(created["sku"], "MCU-S3-01")
        self.assertAlmostEqual(created["unit_cost"], 450.5)

        # Duplicate creation rejected
        dup_res = self.client.post(
            "/api/components",
            json={"name": "esp32-s3 devkit", "category": "Microcontrollers", "total_stock": 5},
        )
        self.assertEqual(dup_res.status_code, 400)

        # 2. Edit component (same id preserved, created_at preserved, location/sku/cost updated)
        before_rows = asyncio.run(db_query("SELECT created_at FROM components WHERE id = ?", [comp_id]))
        orig_created_at = before_rows[0]["created_at"]

        upd_res = self.client.put(
            f"/api/components/{comp_id}",
            json={
                "name": "ESP32-S3 DevKit Pro",
                "category": "Microcontrollers",
                "description": "Updated spec",
                "sku": "MCU-S3-PRO",
                "cabinet": "Lab D",
                "shelf": "Shelf 9",
                "unit_cost": 525.0,
                "total_stock": 15,
            },
        )
        self.assertEqual(upd_res.status_code, 200, upd_res.text)
        updated = upd_res.json()
        self.assertEqual(updated["id"], comp_id)
        self.assertEqual(updated["name"], "ESP32-S3 DevKit Pro")
        self.assertEqual(updated["cabinet"], "Lab D")
        self.assertEqual(updated["shelf"], "Shelf 9")
        self.assertEqual(updated["sku"], "MCU-S3-PRO")
        self.assertEqual(updated["total_stock"], 15)
        self.assertEqual(updated["available_stock"], 15)
        self.assertAlmostEqual(updated["unit_cost"], 525.0)

        # Verify directly in DB across fresh read & cache clear
        asyncio.run(COMPONENTS_CACHE.clear())
        rows = self.client.get("/api/components").json()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["id"], comp_id)
        self.assertEqual(rows[0]["name"], "ESP32-S3 DevKit Pro")
        self.assertEqual(rows[0]["cabinet"], "Lab D")
        self.assertEqual(rows[0]["shelf"], "Shelf 9")
        self.assertEqual(rows[0]["created_at"], orig_created_at)

        # 3. Atomic restock via stock_delta
        restock_res = self.client.put(
            f"/api/components/{comp_id}",
            json={"stock_delta": 5},
        )
        self.assertEqual(restock_res.status_code, 200, restock_res.text)
        self.assertEqual(restock_res.json()["total_stock"], 20)
        self.assertEqual(restock_res.json()["available_stock"], 20)

        # Unauthorized student cannot create/update/delete components
        self._as(self.student_user)
        self.assertEqual(self.client.put(f"/api/components/{comp_id}", json={"name": "Hack"}).status_code, 403)
        self.assertEqual(self.client.delete(f"/api/components/{comp_id}").status_code, 403)

        # 4. Delete component removes it permanently from D1
        self._as(self.admin_user)
        del_res = self.client.delete(f"/api/components/{comp_id}")
        self.assertEqual(del_res.status_code, 200, del_res.text)
        self.assertEqual(self.client.get("/api/components").json(), [])

    def test_purchase_order_create_edit_delete_stock_consistency(self):
        self._as(self.admin_user)

        # 1. Create PO with custom component (no component_id) -> auto-creates component & PO
        po_res = self.client.post(
            "/api/purchase-orders",
            json={
                "supplier_name": "Robu Electronics",
                "component_id": "",
                "component_name": "Logic Analyzer 8CH",
                "component_category": "Prototyping & Tools",
                "quantity": 4,
                "unit_cost": 750.0,
                "cabinet": "Lab B",
                "shelf": "Drawer 2",
            },
        )
        self.assertEqual(po_res.status_code, 200, po_res.text)
        po = po_res.json()
        po_id = po["id"]
        comp_id = po["component_id"]
        self.assertTrue(po["po_number"].startswith("PO-"))
        self.assertTrue(comp_id)

        comps = self.client.get("/api/components").json()
        self.assertEqual(len(comps), 1)
        self.assertEqual(comps[0]["id"], comp_id)
        self.assertEqual(comps[0]["total_stock"], 4)
        self.assertEqual(comps[0]["available_stock"], 4)

        # 2. Edit PO quantity 4 -> 7 => component stock becomes 7
        upd_res = self.client.put(
            f"/api/purchase-orders/{po_id}",
            json={"supplier_name": "Robu India Pvt Ltd", "quantity": 7, "unit_cost": 800.0},
        )
        self.assertEqual(upd_res.status_code, 200, upd_res.text)
        self.assertEqual(upd_res.json()["supplier_name"], "Robu India Pvt Ltd")
        self.assertEqual(upd_res.json()["quantity"], 7)

        comps_after_edit = self.client.get("/api/components").json()
        self.assertEqual(comps_after_edit[0]["total_stock"], 7)
        self.assertEqual(comps_after_edit[0]["available_stock"], 7)

        # Component linked to PO cannot be deleted while PO history exists
        self.assertEqual(self.client.delete(f"/api/components/{comp_id}").status_code, 400)

        # 3. Delete PO => rolls back stock to 0
        del_res = self.client.delete(f"/api/purchase-orders/{po_id}")
        self.assertEqual(del_res.status_code, 200, del_res.text)
        self.assertEqual(self.client.get("/api/purchase-orders").json(), [])
        comps_after_del = self.client.get("/api/components").json()
        self.assertEqual(comps_after_del[0]["total_stock"], 0)
        self.assertEqual(comps_after_del[0]["available_stock"], 0)

    def test_system_settings_d1_persistence_and_rbac(self):
        # Student forbidden
        self._as(self.student_user)
        self.assertEqual(self.client.get("/api/system-settings").status_code, 403)
        self.assertEqual(self.client.put("/api/system-settings", json={"max_borrow_days": 21}).status_code, 403)

        # Admin reads defaults, updates settings, verifies persisted in D1 across calls
        self._as(self.admin_user)
        init_res = self.client.get("/api/system-settings")
        self.assertEqual(init_res.status_code, 200)
        self.assertEqual(init_res.json()["max_borrow_days"], 14)

        bad_res = self.client.put("/api/system-settings", json={"max_borrow_days": 0})
        self.assertEqual(bad_res.status_code, 400)

        save_res = self.client.put(
            "/api/system-settings",
            json={
                "max_borrow_days": 21,
                "max_items_per_student": 5,
                "auto_approve_consumables": False,
                "email_alerts": False,
            },
        )
        self.assertEqual(save_res.status_code, 200, save_res.text)
        self.assertIsNotNone(save_res.json()["updated_at"])

        # Faculty reads updated policy from D1
        self._as(self.faculty_user)
        fac_res = self.client.get("/api/system-settings")
        self.assertEqual(fac_res.status_code, 200)
        data = fac_res.json()
        self.assertEqual(data["max_borrow_days"], 21)
        self.assertEqual(data["max_items_per_student"], 5)
        self.assertFalse(data["auto_approve_consumables"])
        self.assertFalse(data["email_alerts"])

    def test_notifications_and_profile_update_no_memory_fallback(self):
        # Poison in-memory list to verify GET /api/notifications never returns fake in-memory rows when DB is empty
        in_memory_notifications.append(
            {
                "id": "fake-mem-notif",
                "tenant_id": DEFAULT_TENANT_ID,
                "user_id": "stu-pers-1",
                "title": "Fake In-Memory",
                "message": "Should never appear",
                "is_read": False,
            }
        )
        in_memory_activity_logs.append(
            {
                "id": "fake-mem-log",
                "tenant_id": DEFAULT_TENANT_ID,
                "user_id": "adm-pers-1",
                "action": "FAKE",
            }
        )

        self._as(self.student_user)
        notif_res = self.client.get("/api/notifications")
        self.assertEqual(notif_res.status_code, 200)
        self.assertEqual(notif_res.json(), [])
        self.assertEqual(self.client.put("/api/notifications/missing-id/read").status_code, 404)

        # Admin edits student profile -> preserved id/created_at and persisted in D1
        self._as(self.admin_user)
        logs_res = self.client.get("/api/activity-logs")
        self.assertEqual(logs_res.status_code, 200)
        self.assertEqual(logs_res.json(), [])

        prof_upd = self.client.put(
            "/api/profiles/stu-pers-1",
            json={
                "email": "stu-pers-1@kgkite.ac.in",
                "full_name": "Updated Student Name",
                "role": "student",
                "department": "ECE",
                "phone": "9876543210",
                "register_number": "711722106099",
                "roll_number": "22EC099",
                "institution": "KGISL Institute of Technology",
                "is_active": True,
            },
        )
        self.assertEqual(prof_upd.status_code, 200, prof_upd.text)
        self.assertEqual(prof_upd.json()["user"]["full_name"], "Updated Student Name")

        # Verify direct DB query across fresh call
        self._as(self.student_user)
        me_res = self.client.get("/api/profiles/stu-pers-1")
        self.assertEqual(me_res.status_code, 200)
        self.assertEqual(me_res.json()["full_name"], "Updated Student Name")
        self.assertEqual(me_res.json()["department"], "ECE")
        self.assertEqual(me_res.json()["created_at"], "2026-01-01T00:00:00Z")


if __name__ == "__main__":
    unittest.main()
