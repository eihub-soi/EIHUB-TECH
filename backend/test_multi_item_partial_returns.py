"""
End-to-end tests for multi-component requests, View Details breakdown,
and component-wise staged partial returns linked to the original request code.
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


class TestMultiItemPartialReturns(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        app.dependency_overrides.clear()
        self.uid_prefix = f"multi_{uuid.uuid4().hex[:8]}"
        self.stud1 = f"{self.uid_prefix}_stud1"
        self.fac1 = f"{self.uid_prefix}_fac1"
        self.admin1 = f"{self.uid_prefix}_admin1"
        self.comps = [f"{self.uid_prefix}_c{i}" for i in range(6)]
        self.initial_stocks = [10, 12, 20, 8, 5, 30]

        async def _seed():
            conn = SQLiteD1Client._get_shared_connection()
            SQLiteD1Client.init_test_fixture_schema(conn.cursor())
            conn.commit()
            await REQUESTS_CACHE.clear()
            await COMPONENTS_CACHE.clear()

            await db_execute(
                """
                INSERT OR REPLACE INTO profiles (id, tenant_id, email, full_name, role, register_number, department, is_active)
                VALUES (?, ?, ?, 'Student Multi', 'student', '22EC555', 'ECE', 1)
                """,
                [self.stud1, DEFAULT_TENANT_ID, f"{self.stud1}@kgkite.ac.in"],
            )
            await db_execute(
                """
                INSERT OR REPLACE INTO profiles (id, tenant_id, email, full_name, role, is_active)
                VALUES (?, ?, ?, 'Faculty Multi', 'faculty', 1)
                """,
                [self.fac1, DEFAULT_TENANT_ID, f"{self.fac1}@kgkite.ac.in"],
            )
            await db_execute(
                """
                INSERT OR REPLACE INTO profiles (id, tenant_id, email, full_name, role, is_active)
                VALUES (?, ?, ?, 'Admin Multi', 'admin', 1)
                """,
                [self.admin1, DEFAULT_TENANT_ID, f"{self.admin1}@kgkite.ac.in"],
            )
            names = [
                "ESP32 Development Board",
                "Arduino UNO",
                "Jumper Wires",
                "Breadboard",
                "DHT22 Sensor",
                "Resistors",
            ]
            for idx, cid in enumerate(self.comps):
                await db_execute(
                    """
                    INSERT OR REPLACE INTO components (id, tenant_id, name, category, total_stock, available_stock, location)
                    VALUES (?, ?, ?, 'Lab Kit', ?, ?, 'Cab-A1')
                    """,
                    [cid, DEFAULT_TENANT_ID, names[idx], self.initial_stocks[idx], self.initial_stocks[idx]],
                )

        asyncio.run(_seed())

    def _as_user(self, user_id: str, role: str, name: str):
        app.dependency_overrides[get_current_user] = lambda: {
            "id": user_id,
            "uid": user_id,
            "name": name,
            "role": role,
            "email": f"{user_id}@kgkite.ac.in",
            "full_name": name,
            "tenant_id": DEFAULT_TENANT_ID,
        }

    def _get_stock(self, cid: str) -> int:
        rows = asyncio.run(
            db_query(
                "SELECT available_stock FROM components WHERE id = ? AND tenant_id = ?",
                [cid, DEFAULT_TENANT_ID],
            )
        )
        return int(rows[0]["available_stock"])

    def test_full_six_item_and_two_stage_partial_return_lifecycle(self):
        # 1. Student submits 1 request with 6 components (including a duplicate entry merged)
        self._as_user(self.stud1, "student", "Student Multi")
        submit_payload = {
            "student_id": self.stud1,
            "purpose": "IoT Weather Station",
            "expected_return_at": "2027-01-15T00:00:00Z",
            "items": [
                {"component_id": self.comps[0], "quantity": 1},
                {"component_id": self.comps[0], "quantity": 1},  # combined -> 2
                {"component_id": self.comps[1], "quantity": 3},
                {"component_id": self.comps[2], "quantity": 5},
                {"component_id": self.comps[3], "quantity": 2},
                {"component_id": self.comps[4], "quantity": 1},
                {"component_id": self.comps[5], "quantity": 10},
            ],
        }
        res = self.client.post("/api/requests/submit", json=submit_payload)
        self.assertEqual(res.status_code, 200, res.text)
        req_data = res.json()
        req_id = req_data["id"]
        orig_code = req_data["request_code"]
        self.assertTrue(orig_code.startswith("REQ-"))
        self.assertEqual(len(req_data["items"]), 6)
        self.assertEqual(req_data["items"][0]["requested_qty"], 2)

        # 2. Faculty inspects View Details before approval
        self._as_user(self.fac1, "faculty", "Faculty Multi")
        detail_res = self.client.get(f"/api/requests/{req_id}")
        self.assertEqual(detail_res.status_code, 200, detail_res.text)
        detail = detail_res.json()
        self.assertEqual(detail["request_code"], orig_code)
        self.assertEqual(len(detail["items"]), 6)
        self.assertEqual(detail["items"][0]["available_stock"], self.initial_stocks[0])

        # 3. Faculty approves full multi-item request -> stock decrements for all 6
        app_res = self.client.post(
            f"/api/requests/{req_id}/approve",
            json={"remarks": "Approved all 6 items"},
        )
        self.assertEqual(app_res.status_code, 200, app_res.text)
        requested_qtys = [2, 3, 5, 2, 1, 10]
        for idx, cid in enumerate(self.comps):
            self.assertEqual(self._get_stock(cid), self.initial_stocks[idx] - requested_qtys[idx])

        # 4. Student submits Stage 1 partial return (comp0: 2, comp1: 1)
        self._as_user(self.stud1, "student", "Student Multi")
        ret1_res = self.client.post(
            f"/api/requests/{req_id}/return-request",
            json={
                "condition": "Good Working Condition",
                "description": "Returning ESP32 and 1 Arduino UNO first",
                "items": [
                    {"component_id": self.comps[0], "quantity": 2},
                    {"component_id": self.comps[1], "quantity": 1},
                ],
            },
        )
        self.assertEqual(ret1_res.status_code, 200, ret1_res.text)
        ret1_body = ret1_res.json()
        ret1_id = ret1_body["id"]
        self.assertEqual(ret1_body["original_request_code"], orig_code)
        self.assertTrue(ret1_body["return_code"].startswith("RET-"))

        # Stock must NOT increase before faculty approves
        self.assertEqual(self._get_stock(self.comps[0]), self.initial_stocks[0] - 2)
        self.assertEqual(self._get_stock(self.comps[1]), self.initial_stocks[1] - 3)

        # 5. Faculty & Admin both see the return request linked to original request_code
        for role_id, role_name in [(self.fac1, "faculty"), (self.admin1, "admin")]:
            self._as_user(role_id, role_name, "Reviewer")
            list_res = self.client.get("/api/return-requests?status=pending")
            self.assertEqual(list_res.status_code, 200)
            payload = list_res.json()
            rows = payload if isinstance(payload, list) else payload.get("items", [])
            matching = [r for r in rows if (r.get("return_record_id") or r.get("id")) == ret1_id]
            self.assertEqual(len(matching), 1)
            self.assertEqual(matching[0]["original_request_code"], orig_code)

        # 6. Faculty approves Stage 1 partial return -> stock restores ONLY for comp0 (+2) and comp1 (+1)
        self._as_user(self.fac1, "faculty", "Faculty Multi")
        ret1_app = self.client.post(
            f"/api/return-requests/{ret1_id}/approve",
            json={"remarks": "Stage 1 verified and restocked"},
        )
        self.assertEqual(ret1_app.status_code, 200, ret1_app.text)
        self.assertEqual(ret1_app.json()["parent_status"], "partially-returned")
        self.assertEqual(self._get_stock(self.comps[0]), self.initial_stocks[0])
        self.assertEqual(self._get_stock(self.comps[1]), self.initial_stocks[1] - 2)

        # Duplicate approval of ret1 must fail (no double stock increment)
        dup_app = self.client.post(f"/api/return-requests/{ret1_id}/approve", json={"remarks": "Dup"})
        self.assertIn(dup_app.status_code, (400, 409))
        self.assertEqual(self._get_stock(self.comps[0]), self.initial_stocks[0])

        # 7. Over-return validation: comp1 only has 2 outstanding, trying 3 must fail
        self._as_user(self.stud1, "student", "Student Multi")
        over_res = self.client.post(
            f"/api/requests/{req_id}/return-request",
            json={
                "condition": "Good Working Condition",
                "items": [{"component_id": self.comps[1], "quantity": 3}],
            },
        )
        self.assertEqual(over_res.status_code, 400)

        # 8. Rejected return flow: submit comp2 (5) -> faculty rejects -> stock unchanged -> resubmit ok
        ret_rej_sub = self.client.post(
            f"/api/requests/{req_id}/return-request",
            json={
                "condition": "Minor Wear",
                "items": [{"component_id": self.comps[2], "quantity": 5}],
            },
        )
        self.assertEqual(ret_rej_sub.status_code, 200)
        ret_rej_id = ret_rej_sub.json()["id"]

        self._as_user(self.admin1, "admin", "Admin Multi")
        rej_res = self.client.post(
            f"/api/return-requests/{ret_rej_id}/reject",
            json={"remarks": "Missing 2 female-to-female jumper wires"},
        )
        self.assertEqual(rej_res.status_code, 200, rej_res.text)
        self.assertEqual(self._get_stock(self.comps[2]), self.initial_stocks[2] - 5)

        # 9. Stage 2 partial return for ALL remaining outstanding quantities
        self._as_user(self.stud1, "student", "Student Multi")
        ret2_res = self.client.post(
            f"/api/requests/{req_id}/return-request",
            json={
                "condition": "Good Working Condition",
                "description": "Returning all remaining items",
                "items": [
                    {"component_id": self.comps[1], "quantity": 2},
                    {"component_id": self.comps[2], "quantity": 5},
                    {"component_id": self.comps[3], "quantity": 2},
                    {"component_id": self.comps[4], "quantity": 1},
                    {"component_id": self.comps[5], "quantity": 10},
                ],
            },
        )
        self.assertEqual(ret2_res.status_code, 200, ret2_res.text)
        ret2_id = ret2_res.json()["id"]

        # 10. Faculty approves Stage 2 -> all stock restored & parent becomes 'returned'
        self._as_user(self.fac1, "faculty", "Faculty Multi")
        ret2_app = self.client.post(
            f"/api/return-requests/{ret2_id}/approve",
            json={"remarks": "All remaining items verified"},
        )
        self.assertEqual(ret2_app.status_code, 200, ret2_app.text)
        self.assertEqual(ret2_app.json()["parent_status"], "returned")
        for idx, cid in enumerate(self.comps):
            self.assertEqual(self._get_stock(cid), self.initial_stocks[idx])

    def test_item_level_decision_and_insufficient_stock(self):
        # Insufficient stock on submit
        self._as_user(self.stud1, "student", "Student Multi")
        bad_res = self.client.post(
            "/api/requests/submit",
            json={
                "student_id": self.stud1,
                "purpose": "Too many DHT22",
                "items": [{"component_id": self.comps[4], "quantity": 99}],
            },
        )
        self.assertEqual(bad_res.status_code, 400)

        # Submit 2 items, approve item 0 and reject item 1
        sub_res = self.client.post(
            "/api/requests/submit",
            json={
                "student_id": self.stud1,
                "purpose": "Partial item approval test",
                "items": [
                    {"component_id": self.comps[0], "quantity": 2},
                    {"component_id": self.comps[1], "quantity": 3},
                ],
            },
        )
        self.assertEqual(sub_res.status_code, 200)
        req = sub_res.json()
        item0_id = req["items"][0]["id"]
        item1_id = req["items"][1]["id"]

        self._as_user(self.fac1, "faculty", "Faculty Multi")
        app_res = self.client.post(
            f"/api/requests/{req['id']}/approve",
            json={
                "remarks": "Approved ESP32 only",
                "item_decisions": [
                    {"item_id": item0_id, "action": "approve"},
                    {"item_id": item1_id, "action": "reject", "remarks": "Reserved for class"},
                ],
            },
        )
        self.assertEqual(app_res.status_code, 200, app_res.text)
        # Comp0 decremented by 2, Comp1 untouched
        self.assertEqual(self._get_stock(self.comps[0]), self.initial_stocks[0] - 2)
        self.assertEqual(self._get_stock(self.comps[1]), self.initial_stocks[1])
