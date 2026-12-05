import unittest
import os
import io
import json
from unittest.mock import patch, MagicMock
import httpx
from fastapi.testclient import TestClient

# Mock environment variables before importing app
os.environ["ENVIRONMENT"] = "development"
os.environ["SECRET_KEY"] = "testsecret"
os.environ["DATABASE_URL"] = "sqlite:///:memory:"
os.environ["FIREBASE_SERVICE_ACCOUNT_JSON_PATH"] = ""
os.environ["BREVO_API_KEY"] = ""

from app.main import app, get_current_user, require_admin, require_faculty_or_admin, db_query, db_execute

class TestSecurityHardening(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        from app.main import RATE_LIMIT_REQUESTS
        RATE_LIMIT_REQUESTS.clear()
        
        # In-memory database setup for tests
        import asyncio
        async def init_db():
            await db_execute("DROP TABLE IF EXISTS profiles")
            await db_execute("DROP TABLE IF EXISTS components")
            await db_execute("DROP TABLE IF EXISTS requests")
            await db_execute("DROP TABLE IF EXISTS purchase_orders")
            await db_execute("DROP TABLE IF EXISTS reminder_logs")
            
            await db_execute("""
                CREATE TABLE profiles (
                    id VARCHAR(255) PRIMARY KEY,
                    tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub',
                    firebase_uid VARCHAR(255),
                    email VARCHAR(255) UNIQUE,
                    full_name VARCHAR(255),
                    role VARCHAR(255),
                    phone VARCHAR(255),
                    department VARCHAR(255),
                    institution VARCHAR(255),
                    register_number VARCHAR(255),
                    roll_number VARCHAR(255),
                    year_of_study VARCHAR(255),
                    faculty_id VARCHAR(255),
                    username VARCHAR(255),
                    is_active INTEGER DEFAULT 1,
                    auth_sync_status VARCHAR(64),
                    created_at VARCHAR(255),
                    updated_at VARCHAR(255)
                )
            """)
            
            await db_execute("""
                CREATE TABLE components (
                    id VARCHAR(255) PRIMARY KEY,
                    tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub',
                    sku VARCHAR(255),
                    name VARCHAR(255),
                    category VARCHAR(255),
                    description TEXT,
                    total_stock INTEGER,
                    available_stock INTEGER,
                    borrowed_stock INTEGER DEFAULT 0,
                    cabinet VARCHAR(255),
                    shelf VARCHAR(255),
                    location VARCHAR(255),
                    location_details VARCHAR(255),
                    image_url VARCHAR(255),
                    unit VARCHAR(50),
                    unit_cost REAL,
                    updated_at VARCHAR(255),
                    created_at VARCHAR(255)
                )
            """)
            
            await db_execute("""
                CREATE TABLE requests (
                    id VARCHAR(255) PRIMARY KEY,
                    tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub',
                    student_id VARCHAR(255),
                    component_id VARCHAR(255),
                    quantity INTEGER,
                    status VARCHAR(255),
                    notes TEXT,
                    reject_reason TEXT,
                    requested_at VARCHAR(255),
                    reviewed_by VARCHAR(255),
                    reviewed_at VARCHAR(255),
                    return_requested_at VARCHAR(255),
                    returned_at VARCHAR(255),
                    return_reviewed_by VARCHAR(255),
                    created_at VARCHAR(255),
                    request_code VARCHAR(255),
                    verification_token VARCHAR(255)
                )
            """)
            await db_execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_request_code_unique "
                "ON requests(request_code) WHERE request_code IS NOT NULL AND request_code != ''"
            )
            
            await db_execute("""
                CREATE TABLE purchase_orders (
                    id VARCHAR(255) PRIMARY KEY,
                    tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub',
                    po_number VARCHAR(255),
                    supplier_name VARCHAR(255),
                    component_id VARCHAR(255),
                    component_name VARCHAR(255),
                    component_category VARCHAR(255),
                    quantity INTEGER,
                    unit_cost REAL,
                    total_cost REAL,
                    purchased_by VARCHAR(255),
                    purchased_by_name VARCHAR(255),
                    invoice_ref VARCHAR(255),
                    cabinet VARCHAR(255),
                    shelf VARCHAR(255),
                    status VARCHAR(255),
                    purchased_at VARCHAR(255),
                    created_at VARCHAR(255)
                )
            """)
            
        asyncio.run(init_db())
        
        # Default mock user
        self.mock_user = {
            "uid": "usr-student-1",
            "id": "usr-student-1",
            "email": "student@kgkite.ac.in",
            "name": "John Student",
            "role": "student"
        }
        
        # Override dependency
        app.dependency_overrides[get_current_user] = lambda: self.mock_user

    def tearDown(self):
        app.dependency_overrides.clear()
        if hasattr(app.state, "rate_limiter"):
            delattr(app.state, "rate_limiter")
        from app.main import RATE_LIMIT_REQUESTS
        RATE_LIMIT_REQUESTS.clear()

    @patch.dict(os.environ, {"ENV": "production"})
    def test_production_auth_bypass_prevention(self):
        # Override to use original dependency to test it
        app.dependency_overrides.clear()
        
        # Under production mode, demo/mock tokens should be rejected
        headers = {"Authorization": "Bearer demo-admin"}
        response = self.client.get("/api/notifications", headers=headers)
        self.assertEqual(response.status_code, 401, f"Failed: {response.json()}")
        self.assertIn("bypass is disabled", response.json()["detail"])

        # Raw user ID tokens should also be rejected in production
        headers = {"Authorization": "Bearer usr-admin-1"}
        response = self.client.get("/api/notifications", headers=headers)
        self.assertEqual(response.status_code, 401, f"Failed: {response.json()}")
        self.assertIn("bypass is disabled", response.json()["detail"])

    @patch.dict(os.environ, {"ENV": "production"})
    def test_production_email_domain_enforcement(self):
        app.dependency_overrides.clear()
        
        # Mock Firebase token verification success but with external email domain
        with patch("firebase_admin.auth.verify_id_token") as mock_verify:
            mock_verify.return_value = {
                "uid": "usr-external-1",
                "email": "attacker@gmail.com",
                "name": "Attacker"
            }
            headers = {"Authorization": "Bearer dummy.jwt.token"}
            response = self.client.get("/api/notifications", headers=headers)
            self.assertEqual(response.status_code, 403, f"Response: {response.status_code} - {response.text}")
            self.assertIn("official @kgkite.ac.in accounts", response.json()["detail"])

    @patch.dict(os.environ, {"CRON_SECRET": "my_secure_cron_token"})
    def test_cron_endpoint_auth(self):
        # Missing header should fail
        response = self.client.post("/api/cron/check-reminders")
        self.assertEqual(response.status_code, 401)
        
        # Bad token should fail
        response = self.client.post("/api/cron/check-reminders", headers={"Authorization": "Bearer badtoken"})
        self.assertEqual(response.status_code, 401)
        
        # Correct token should pass
        response = self.client.post("/api/cron/check-reminders", headers={"Authorization": "Bearer my_secure_cron_token"})
        self.assertEqual(response.status_code, 200)

    def test_purchase_orders_list_protection(self):
        # Student should be forbidden
        self.mock_user["role"] = "student"
        response = self.client.get("/api/purchase-orders")
        self.assertEqual(response.status_code, 403)
        
        # Faculty should be forbidden
        self.mock_user["role"] = "faculty"
        response = self.client.get("/api/purchase-orders")
        self.assertEqual(response.status_code, 403)
        
        # Admin should pass
        self.mock_user["role"] = "admin"
        response = self.client.get("/api/purchase-orders")
        self.assertEqual(response.status_code, 200)

    def test_reviewer_spoofing_prevention(self):
        import asyncio
        
        # Insert a pending request and component
        async def insert_test_data():
            await db_execute("INSERT INTO components (id, sku, name, total_stock, available_stock) VALUES ('comp-1', 'SKU1', 'Arduino', 10, 10)")
            await db_execute("INSERT INTO profiles (id, email, full_name, role) VALUES ('usr-student-1', 'student@kgkite.ac.in', 'John Student', 'student')")
            await db_execute("INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES ('req-1', 'usr-student-1', 'comp-1', 2, 'pending', '2026-08-22T00:00:00Z')")
        
        asyncio.run(insert_test_data())
        
        # Approve as admin "usr-admin-real", but body attempts to spoof reviewer as "usr-faculty-spoofed"
        self.mock_user["uid"] = "usr-admin-real"
        self.mock_user["name"] = "Real Admin"
        self.mock_user["role"] = "admin"
        
        payload = {
            "reviewed_by": "usr-faculty-spoofed",
            "notes": "Legit approve"
        }
        
        response = self.client.post("/api/requests/req-1/approve", json=payload)
        self.assertEqual(response.status_code, 200)
        
        # Verify DB reflects the real authenticated user "usr-admin-real" rather than the body value
        async def check_db():
            rows = await db_query("SELECT reviewed_by FROM requests WHERE id = 'req-1'")
            return rows[0]["reviewed_by"]
            
        reviewed_by = asyncio.run(check_db())
        self.assertEqual(reviewed_by, "usr-admin-real")

    def test_student_return_idor_prevention(self):
        import asyncio
        async def insert_data():
            await db_execute("INSERT INTO components (id, sku, name, total_stock, available_stock) VALUES ('comp-1', 'SKU1', 'Arduino', 10, 10)")
            await db_execute("INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES ('req-2', 'usr-student-other', 'comp-1', 1, 'approved', '2026-08-22T00:00:00Z')")
        asyncio.run(insert_data())
        
        # Student usr-student-1 tries to trigger return on req-2 (belongs to usr-student-other)
        self.mock_user["uid"] = "usr-student-1"
        self.mock_user["role"] = "student"
        
        response = self.client.post("/api/requests/req-2/return-request", json={"notes": "returning"})
        self.assertEqual(response.status_code, 403)
        self.assertIn("not authorized", response.json()["detail"])

    def test_negative_zero_quantity_protection(self):
        # Try to submit request with quantity 0
        payload = {
            "student_id": "usr-student-1",
            "component_id": "comp-1",
            "quantity": 0,
            "notes": "Testing"
        }
        response = self.client.post("/api/requests/submit", json=payload)
        self.assertEqual(response.status_code, 400)
        self.assertIn("greater than zero", response.json()["detail"])
        
        # Try to submit request with negative quantity
        payload["quantity"] = -5
        response = self.client.post("/api/requests/submit", json=payload)
        self.assertEqual(response.status_code, 400)
        self.assertIn("greater than zero", response.json()["detail"])

    def test_profile_deletion_referenced_by_active_borrow(self):
        import asyncio
        async def insert_data():
            await db_execute("INSERT INTO components (id, sku, name, total_stock, available_stock) VALUES ('comp-1', 'SKU1', 'Arduino', 10, 10)")
            await db_execute("INSERT INTO profiles (id, email, full_name, role) VALUES ('usr-borrower-1', 'borrower@kgkite.ac.in', 'Borrower User', 'student')")
            await db_execute("INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES ('req-3', 'usr-borrower-1', 'comp-1', 1, 'approved', '2026-08-22T00:00:00Z')")
        asyncio.run(insert_data())
        
        self.mock_user["role"] = "admin"
        response = self.client.delete("/api/profiles/usr-borrower-1")
        self.assertEqual(response.status_code, 400)
        self.assertIn("active borrowed components", response.json()["detail"])

    def test_component_deletion_referenced_by_requests(self):
        import asyncio
        async def insert_data():
            await db_execute("INSERT INTO components (id, sku, name, total_stock, available_stock) VALUES ('comp-active', 'SKU-ACTIVE', 'Active Component', 5, 5)")
            await db_execute("INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES ('req-4', 'usr-student-1', 'comp-active', 1, 'pending', '2026-08-22T00:00:00Z')")
        asyncio.run(insert_data())
        
        self.mock_user["role"] = "admin"
        response = self.client.delete("/api/components/comp-active")
        self.assertEqual(response.status_code, 400)
        self.assertIn("referenced by active or pending", response.json()["detail"])

    def test_public_receipt_verification(self):
        import asyncio
        secure_tok = "tok_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c"
        async def insert_data():
            await db_execute("INSERT INTO components (id, sku, name, category, image_url) VALUES ('comp-rec', 'SKU-REC', 'Arduino Board', 'Microcontrollers', 'http://example.com/logo.jpg')")
            await db_execute("INSERT INTO profiles (id, full_name, email, register_number) VALUES ('student-rec', 'Alice Student', 'alice@kgkite.ac.in', '711721104099')")
            await db_execute(
                "INSERT INTO requests (id, student_id, component_id, quantity, status, notes, requested_at, verification_token) VALUES ('12345678-abcd-1234-abcd-1234567890ab', 'student-rec', 'comp-rec', 2, 'approved', 'Project Work', '2026-08-22T00:00:00Z', ?)",
                [secure_tok]
            )
        asyncio.run(insert_data())
        
        # 1. Anonymous visitor: predictable codes (REQ-..., raw UUID) must be rejected without leaking existence
        app.dependency_overrides.clear()
        res_short = self.client.get("/api/requests/verify/REQ-12345678")
        self.assertEqual(res_short.status_code, 404)
        res_uuid = self.client.get("/api/requests/verify/12345678-abcd-1234-abcd-1234567890ab")
        self.assertEqual(res_uuid.status_code, 404)

        # 2. Anonymous visitor with valid cryptographically secure token receives minimal non-PII response
        response = self.client.get(f"/api/requests/verify/{secure_tok}")
        self.assertEqual(response.status_code, 200, f"Failed: {response.text}")
        data = response.json()
        self.assertTrue(data["valid"])
        self.assertEqual(data["component_name"], "Arduino Board")
        self.assertEqual(data["quantity"], 2)
        self.assertNotIn("student_name", data)
        self.assertNotIn("student_email", data)
        self.assertNotIn("student_register_no", data)
        self.assertNotIn("student_id", data)

        # 3. Authenticated owner student can retrieve full receipt details
        self.mock_user["uid"] = "student-rec"
        self.mock_user["role"] = "student"
        app.dependency_overrides[get_current_user] = lambda: self.mock_user
        res_owner = self.client.get(f"/api/requests/verify/{secure_tok}")
        self.assertEqual(res_owner.status_code, 200)
        self.assertEqual(res_owner.json()["student_name"], "Alice Student")
        self.assertEqual(res_owner.json()["student_email"], "alice@kgkite.ac.in")

        # 4. Authenticated different student cannot probe by predictable code
        self.mock_user["uid"] = "student-other"
        self.mock_user["role"] = "student"
        res_other = self.client.get("/api/requests/verify/REQ-12345678")
        self.assertEqual(res_other.status_code, 404)

    def test_cache_control_header(self):
        # API request should return no-store Cache-Control header
        response = self.client.get("/api/purchase-orders")
        self.assertIn("Cache-Control", response.headers)
        self.assertEqual(response.headers["Cache-Control"], "no-store, no-cache, must-revalidate, private")

    def test_import_endpoints_file_size_limit(self):
        self.mock_user["role"] = "admin"
        
        # Generate large dummy data (> 5MB)
        large_data = b"x" * (5 * 1024 * 1024 + 100)
        files = {"file": ("test.csv", io.BytesIO(large_data), "text/csv")}
        
        response = self.client.post("/api/admin/components/import/preview", files=files)
        self.assertEqual(response.status_code, 413)
        self.assertIn("File too large", response.json()["detail"])

    @patch("app.main.httpx.AsyncClient.post")
    def test_upstash_redis_rate_limiting(self, mock_post):
        # 1. Allowed request when Upstash Redis atomic Lua script returns count <= limit (count = 1 <= 5)
        mock_resp_allowed = MagicMock()
        mock_resp_allowed.status_code = 200
        mock_resp_allowed.json.return_value = [{"result": 1}]
        mock_post.return_value = mock_resp_allowed

        with patch.dict(os.environ, {
            "UPSTASH_REDIS_REST_URL": "https://fake-redis.upstash.io",
            "UPSTASH_REDIS_REST_TOKEN": "faketoken"
        }):
            res_allowed = self.client.post("/api/auth/reset-link", json={"email": "student@kgkite.ac.in"})
            self.assertEqual(res_allowed.status_code, 200)

        # 2. Blocked request when Upstash Redis returns count > limit (count = 999 > 5)
        mock_resp_exceeded = MagicMock()
        mock_resp_exceeded.status_code = 200
        mock_resp_exceeded.json.return_value = [{"result": 999}]
        mock_post.return_value = mock_resp_exceeded

        with patch.dict(os.environ, {
            "UPSTASH_REDIS_REST_URL": "https://fake-redis.upstash.io",
            "UPSTASH_REDIS_REST_TOKEN": "faketoken"
        }):
            response = self.client.post("/api/auth/reset-link", json={"email": "student@kgkite.ac.in"})
            self.assertEqual(response.status_code, 429)
            self.assertIn("Retry-After", response.headers)

    def test_rate_limiting_sliding_window_multiple_requests(self):
        """Verify: requests below limit are accepted, request at limit is accepted, exceeding limit returns 429"""
        from app.main import rate_limiter
        rate_limiter.reset()

        headers = {"x-forwarded-for": "198.51.100.1"}
        payload = {"email": "student@kgkite.ac.in"}

        # Requests 1 to 4: Below limit (limit is 5 for /auth/reset-link)
        for i in range(4):
            res = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res.status_code, 200, f"Request {i+1} failed with status {res.status_code}")

        # Request 5: At limit
        res_at_limit = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
        self.assertEqual(res_at_limit.status_code, 200, "5th request at limit must be accepted")

        # Request 6: Exceeding limit -> HTTP 429
        res_exceeded = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
        self.assertEqual(res_exceeded.status_code, 429, "6th request exceeding limit must return 429")
        self.assertIn("Retry-After", res_exceeded.headers)
        self.assertEqual(res_exceeded.json()["detail"], "Too many requests. Please try again later.")

    def test_rate_limiting_ip_isolation(self):
        """Verify: rate limits are isolated correctly by client IP address"""
        from app.main import rate_limiter
        rate_limiter.reset()

        ip_a_headers = {"x-forwarded-for": "198.51.100.10"}
        ip_b_headers = {"x-forwarded-for": "198.51.100.20"}
        payload = {"email": "student@kgkite.ac.in"}

        # Exhaust limit for IP A (5 requests)
        for _ in range(5):
            res = self.client.post("/api/auth/reset-link", json=payload, headers=ip_a_headers)
            self.assertEqual(res.status_code, 200)

        # 6th request for IP A returns 429
        res_a_blocked = self.client.post("/api/auth/reset-link", json=payload, headers=ip_a_headers)
        self.assertEqual(res_a_blocked.status_code, 429)

        # IP B should NOT be affected by IP A's limit exhaustion
        res_b_ok = self.client.post("/api/auth/reset-link", json=payload, headers=ip_b_headers)
        self.assertEqual(res_b_ok.status_code, 200, "IP B must not be throttled by IP A")

    def test_rate_limiting_endpoint_independence(self):
        """Verify: exhausting limit on one endpoint category does not throttle independent endpoints"""
        from app.main import rate_limiter
        rate_limiter.reset()

        self.mock_user["role"] = "admin"
        client_headers = {"x-forwarded-for": "198.51.100.30"}

        # Exhaust /auth/reset-link limit (5 requests)
        for _ in range(5):
            self.client.post("/api/auth/reset-link", json={"email": "student@kgkite.ac.in"}, headers=client_headers)

        blocked_reset = self.client.post("/api/auth/reset-link", json={"email": "student@kgkite.ac.in"}, headers=client_headers)
        self.assertEqual(blocked_reset.status_code, 429)

        # Independent endpoint /api/purchase-orders should NOT be throttled
        res_orders = self.client.get("/api/purchase-orders", headers=client_headers)
        self.assertEqual(res_orders.status_code, 200, "Independent endpoint must not be rate limited")
        self.assertNotEqual(res_orders.status_code, 429)

    @patch("app.main.httpx.AsyncClient.post")
    def test_rate_limiting_redis_failure_fallback_to_memory(self, mock_post):
        """Verify: Redis connection failure logs warning and falls back to memory sliding window"""
        mock_post.side_effect = httpx.ConnectError("Connection refused by Upstash Redis")
        from app.main import rate_limiter
        rate_limiter.reset()

        headers = {"x-forwarded-for": "198.51.100.40"}
        payload = {"email": "student@kgkite.ac.in"}

        with patch.dict(os.environ, {
            "UPSTASH_REDIS_REST_URL": "https://unreachable-redis.upstash.io",
            "UPSTASH_REDIS_REST_TOKEN": "some-token"
        }):
            # Requests below memory limit should succeed (fallback to memory)
            for i in range(5):
                res = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
                self.assertEqual(res.status_code, 200, f"Request {i+1} during Redis failure should succeed via memory fallback")

            # Exceeding limit via memory fallback returns 429
            res_exceeded = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res_exceeded.status_code, 429)

    def test_rate_limiting_controlled_configuration_bypass(self):
        """Verify: controlled configuration flag DISABLE_RATE_LIMITING allows explicit test bypass"""
        from app.main import rate_limiter
        rate_limiter.reset()

        headers = {"x-forwarded-for": "198.51.100.50"}
        payload = {"email": "student@kgkite.ac.in"}

        with patch.dict(os.environ, {
            "ENV": "development",
            "ENVIRONMENT": "development",
            "DISABLE_RATE_LIMITING": "true"
        }):
            # Send 10 requests (exceeding normal limit of 5)
            for _ in range(10):
                res = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
                self.assertEqual(res.status_code, 200, "Requests should not be throttled when DISABLE_RATE_LIMITING=true")

    def test_rate_limiting_dependency_injection_override(self):
        """Verify: explicit dependency injection allows substituting rate limiter on app.state"""
        from app.main import RateLimiter

        with patch.dict(os.environ, {"ENV": "development", "ENVIRONMENT": "development"}):
            custom_limiter = RateLimiter(enabled=False)
            app.state.rate_limiter = custom_limiter
            try:
                headers = {"x-forwarded-for": "198.51.100.60"}
                payload = {"email": "student@kgkite.ac.in"}
                for _ in range(7):
                    res = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
                    self.assertEqual(res.status_code, 200)
            finally:
                if hasattr(app.state, "rate_limiter"):
                    delattr(app.state, "rate_limiter")

    def test_rate_limiting_docs_endpoints_exempt(self):
        """Verify: /docs, /redoc, /openapi.json are exempt from rate limiting"""
        from app.main import rate_limiter
        rate_limiter.reset()

        headers = {"x-forwarded-for": "198.51.100.70"}
        for _ in range(15):
            res = self.client.get("/docs", headers=headers)
            self.assertEqual(res.status_code, 200)

    def test_rate_limiting_production_mode_cannot_be_disabled_by_env_flag(self):
        """Verify: in production mode (ENV=production), rate limiting cannot be disabled by environment flags"""
        from app.main import rate_limiter
        rate_limiter.reset()

        headers = {"x-forwarded-for": "198.51.100.80"}
        payload = {"email": "student@kgkite.ac.in"}

        with patch.dict(os.environ, {
            "ENV": "production",
            "DISABLE_RATE_LIMITING": "true",
            "RATE_LIMIT_ENABLED": "false"
        }):
            # Send 5 requests (at limit)
            for _ in range(5):
                res = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
                self.assertEqual(res.status_code, 200)

            # 6th request must still return 429 despite DISABLE_RATE_LIMITING=true
            res_exceeded = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res_exceeded.status_code, 429)

    def test_rate_limiting_production_bypass_flag_protection(self):
        """Verify: production markers (ENV, RENDER) strictly protect rate limiting against bypass flags or corrupted values"""
        from app.main import rate_limiter
        rate_limiter.reset()

        headers = {"x-forwarded-for": "198.51.100.140"}
        payload = {"email": "student@kgkite.ac.in"}

        # 1. RENDER=true with bypass flags
        with patch.dict(os.environ, {
            "RENDER": "true",
            "DISABLE_RATE_LIMITING": "true",
            "RATE_LIMIT_ENABLED": "false"
        }):
            for _ in range(5):
                res = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
                self.assertEqual(res.status_code, 200)
            res_exceeded = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res_exceeded.status_code, 429)

        # 2. Corrupted / invalid flag values in production
        rate_limiter.reset()
        with patch.dict(os.environ, {
            "ENV": "production",
            "DISABLE_RATE_LIMITING": "invalid_setting",
            "RATE_LIMIT_ENABLED": "not_a_bool"
        }):
            for _ in range(5):
                res = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
                self.assertEqual(res.status_code, 200)
            res_exceeded = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res_exceeded.status_code, 429)

    def test_rate_limiting_spoofed_ip_header_validation(self):
        """Verify: invalid/spoofed IP header values are rejected and fall back safely to socket host"""
        from app.main import rate_limiter
        rate_limiter.reset()

        malicious_headers = {"x-forwarded-for": "<script>alert(1)</script>, evil-domain.com"}
        payload = {"email": "student@kgkite.ac.in"}

        res = self.client.post("/api/auth/reset-link", json=payload, headers=malicious_headers)
        self.assertEqual(res.status_code, 200)

        # The rate key should use the safe socket client host (testclient), NOT the script tag
        self.assertNotIn("<script>alert(1)</script>", rate_limiter.requests)

    def test_rate_limiting_trusted_proxy_rfc1918_not_trusted_by_default(self):
        """Verify: RFC1918 (10.x, 172.x, 192.x) peers are NOT trusted by default without explicit TRUSTED_PROXIES"""
        from app.main import rate_limiter
        rate_limiter.reset()

        # Connect from 10.0.1.5 with NO TRUSTED_PROXIES configured
        with patch.dict(os.environ, {}, clear=False):
            if "TRUSTED_PROXIES" in os.environ:
                del os.environ["TRUSTED_PROXIES"]

            untrusted_proxy_client = TestClient(app, client=("10.0.1.5", 50000))
            headers = {"x-forwarded-for": "198.51.100.99"}
            payload = {"email": "student@kgkite.ac.in"}

            res = untrusted_proxy_client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res.status_code, 200)

            # Because 10.0.1.5 is untrusted, X-Forwarded-For is ignored, keyed on socket peer 10.0.1.5
            self.assertTrue(any("10.0.1.5" in k for k in rate_limiter.requests.keys()))
            self.assertFalse(any("198.51.100.99" in k for k in rate_limiter.requests.keys()))

    def test_rate_limiting_explicit_trusted_proxies_cidr_configuration(self):
        """Verify: peer IP in explicitly configured TRUSTED_PROXIES CIDR is trusted and parses X-Forwarded-For"""
        from app.main import rate_limiter
        rate_limiter.reset()

        with patch.dict(os.environ, {"TRUSTED_PROXIES": "10.0.1.0/24"}):
            trusted_proxy_client = TestClient(app, client=("10.0.1.5", 50000))
            headers = {"x-forwarded-for": "198.51.100.99"}
            payload = {"email": "student@kgkite.ac.in"}

            res = trusted_proxy_client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res.status_code, 200)

            # Because 10.0.1.5 matches 10.0.1.0/24 in TRUSTED_PROXIES, X-Forwarded-For is honored
            self.assertTrue(any("198.51.100.99" in k for k in rate_limiter.requests.keys()))
            self.assertFalse(any("10.0.1.5" in k for k in rate_limiter.requests.keys()))

    def test_rate_limiting_multiple_proxy_hops(self):
        """Verify: multiple trusted proxy hops in X-Forwarded-For are traversed right-to-left to find client IP"""
        from app.main import rate_limiter
        rate_limiter.reset()

        with patch.dict(os.environ, {"TRUSTED_PROXIES": "10.0.1.0/24, 10.0.2.0/24"}):
            # Immediate peer is 10.0.1.5 (trusted proxy hop 1).
            # X-Forwarded-For contains: real_client, intermediate_proxy (10.0.2.10 - trusted proxy hop 2)
            proxy_client = TestClient(app, client=("10.0.1.5", 50000))
            headers = {"x-forwarded-for": "198.51.100.200, 10.0.2.10"}
            payload = {"email": "student@kgkite.ac.in"}

            res = proxy_client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res.status_code, 200)

            # 10.0.2.10 is skipped because it's in TRUSTED_PROXIES; 198.51.100.200 is selected
            self.assertTrue(any("198.51.100.200" in k for k in rate_limiter.requests.keys()))
            self.assertFalse(any("10.0.2.10" in k for k in rate_limiter.requests.keys()))

    def test_rate_limiting_direct_origin_access(self):
        """Verify: direct requests to Render origin from untrusted socket peer ignore forwarding headers"""
        from app.main import rate_limiter
        rate_limiter.reset()

        direct_client = TestClient(app, client=("203.0.113.50", 50000))
        headers = {"x-forwarded-for": "1.2.3.4, 5.6.7.8"}
        payload = {"email": "student@kgkite.ac.in"}

        # 5 requests allowed
        for _ in range(5):
            res = direct_client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res.status_code, 200)

        # 6th request blocked with 429
        res_blocked = direct_client.post("/api/auth/reset-link", json=payload, headers=headers)
        self.assertEqual(res_blocked.status_code, 429)

        # Verify rate limiter keyed on direct socket peer 203.0.113.50, not the spoofed headers
        self.assertTrue(any("203.0.113.50" in k for k in rate_limiter.requests.keys()))
        self.assertFalse(any("1.2.3.4" in k for k in rate_limiter.requests.keys()))
        self.assertFalse(any("5.6.7.8" in k for k in rate_limiter.requests.keys()))

    def test_rate_limiting_forged_cf_connecting_ip(self):
        """Verify: forged CF-Connecting-IP is ignored without explicit TRUST_CLOUDFLARE_PROXY"""
        from app.main import rate_limiter
        rate_limiter.reset()

        # 1. Direct origin connection with forged CF-Connecting-IP
        direct_client = TestClient(app, client=("203.0.113.51", 50000))
        headers = {"cf-connecting-ip": "8.8.8.8"}
        payload = {"email": "student@kgkite.ac.in"}

        res = direct_client.post("/api/auth/reset-link", json=payload, headers=headers)
        self.assertEqual(res.status_code, 200)
        self.assertTrue(any("203.0.113.51" in k for k in rate_limiter.requests.keys()))
        self.assertFalse(any("8.8.8.8" in k for k in rate_limiter.requests.keys()))

        # 2. Connection from trusted proxy with forged CF-Connecting-IP and genuine X-Forwarded-For
        rate_limiter.reset()
        with patch.dict(os.environ, {"TRUSTED_PROXIES": "10.0.1.0/24"}):
            proxy_client = TestClient(app, client=("10.0.1.5", 50000))
            headers_proxy = {"cf-connecting-ip": "8.8.8.8", "x-forwarded-for": "198.51.100.77"}
            res2 = proxy_client.post("/api/auth/reset-link", json=payload, headers=headers_proxy)
            self.assertEqual(res2.status_code, 200)
            self.assertTrue(any("198.51.100.77" in k for k in rate_limiter.requests.keys()))
            self.assertFalse(any("8.8.8.8" in k for k in rate_limiter.requests.keys()))

    def test_rate_limiting_forged_x_real_ip(self):
        """Verify: forged X-Real-IP is ignored without explicit TRUST_X_REAL_IP"""
        from app.main import rate_limiter
        rate_limiter.reset()

        direct_client = TestClient(app, client=("203.0.113.52", 50000))
        headers = {"x-real-ip": "9.9.9.9"}
        payload = {"email": "student@kgkite.ac.in"}

        res = direct_client.post("/api/auth/reset-link", json=payload, headers=headers)
        self.assertEqual(res.status_code, 200)
        self.assertTrue(any("203.0.113.52" in k for k in rate_limiter.requests.keys()))
        self.assertFalse(any("9.9.9.9" in k for k in rate_limiter.requests.keys()))

    def test_rate_limiting_forged_x_forwarded_for_proxy_traversal(self):
        """Verify: right-to-left traversal isolates true client IP and rejects prepended forged IPs"""
        from app.main import rate_limiter
        rate_limiter.reset()

        with patch.dict(os.environ, {"TRUSTED_PROXIES": "10.0.1.0/24"}):
            proxy_client = TestClient(app, client=("10.0.1.5", 50000))
            # Attacker at 198.51.100.200 prepends forged 1.1.1.1
            headers_a = {"x-forwarded-for": "1.1.1.1, 198.51.100.200"}
            payload = {"email": "student@kgkite.ac.in"}

            # Send 5 requests for client A
            for _ in range(5):
                res = proxy_client.post("/api/auth/reset-link", json=payload, headers=headers_a)
                self.assertEqual(res.status_code, 200)

            # 6th request from client A returns 429
            res_blocked = proxy_client.post("/api/auth/reset-link", json=payload, headers=headers_a)
            self.assertEqual(res_blocked.status_code, 429)

            # Different client B (198.51.100.201) also prepending forged 1.1.1.1 must NOT be throttled
            headers_b = {"x-forwarded-for": "1.1.1.1, 198.51.100.201"}
            res_b = proxy_client.post("/api/auth/reset-link", json=payload, headers=headers_b)
            self.assertEqual(res_b.status_code, 200, "Client B must not be throttled by Client A's exhaustion")

    def test_rate_limiting_spoofed_cf_connecting_ip_untrusted_peer_even_with_flag(self):
        """Verify: untrusted peer cannot spoof CF-Connecting-IP even if TRUST_CLOUDFLARE_PROXY=true"""
        from app.main import rate_limiter
        rate_limiter.reset()

        with patch.dict(os.environ, {"TRUST_CLOUDFLARE_PROXY": "true"}):
            # Direct socket peer 203.0.113.60 is NOT in TRUSTED_PROXIES
            untrusted_client = TestClient(app, client=("203.0.113.60", 50000))
            headers = {"cf-connecting-ip": "1.1.1.1"}
            payload = {"email": "student@kgkite.ac.in"}

            res = untrusted_client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res.status_code, 200)

            # CF-Connecting-IP must be discarded; rate limit keyed strictly to socket peer 203.0.113.60
            self.assertTrue(any("203.0.113.60" in k for k in rate_limiter.requests.keys()))
            self.assertFalse(any("1.1.1.1" in k for k in rate_limiter.requests.keys()))

    def test_rate_limiting_spoofed_x_forwarded_for_untrusted_peer(self):
        """Verify: untrusted peer cannot spoof X-Forwarded-For header"""
        from app.main import rate_limiter
        rate_limiter.reset()

        untrusted_client = TestClient(app, client=("203.0.113.61", 50000))
        headers = {"x-forwarded-for": "9.9.9.9, 8.8.8.8"}
        payload = {"email": "student@kgkite.ac.in"}

        res = untrusted_client.post("/api/auth/reset-link", json=payload, headers=headers)
        self.assertEqual(res.status_code, 200)

        # X-Forwarded-For must be discarded; rate limit keyed strictly to socket peer 203.0.113.61
        self.assertTrue(any("203.0.113.61" in k for k in rate_limiter.requests.keys()))
        self.assertFalse(any("9.9.9.9" in k for k in rate_limiter.requests.keys()))
        self.assertFalse(any("8.8.8.8" in k for k in rate_limiter.requests.keys()))

    def test_rate_limiting_valid_cf_connecting_ip_from_trusted_peer(self):
        """Verify: valid CF-Connecting-IP is honored only when immediate socket peer is a verified trusted proxy"""
        from app.main import rate_limiter
        rate_limiter.reset()

        with patch.dict(os.environ, {
            "TRUSTED_PROXIES": "192.0.2.1/32",
            "TRUST_CLOUDFLARE_PROXY": "true"
        }):
            # Immediate peer 192.0.2.1 is verified in TRUSTED_PROXIES
            trusted_proxy_client = TestClient(app, client=("192.0.2.1", 50000))
            headers = {"cf-connecting-ip": "198.51.100.88"}
            payload = {"email": "student@kgkite.ac.in"}

            res = trusted_proxy_client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res.status_code, 200)

            # CF-Connecting-IP 198.51.100.88 is honored because peer is trusted
            self.assertTrue(any("198.51.100.88" in k for k in rate_limiter.requests.keys()))
            self.assertFalse(any("192.0.2.1" in k for k in rate_limiter.requests.keys()))

    def test_rate_limiting_missing_and_malformed_forwarding_headers(self):
        """Verify: missing or malformed forwarding headers from trusted proxy fall back safely to socket peer"""
        from app.main import rate_limiter
        rate_limiter.reset()

        with patch.dict(os.environ, {"TRUSTED_PROXIES": "192.0.2.1/32"}):
            proxy_client = TestClient(app, client=("192.0.2.1", 50000))
            payload = {"email": "student@kgkite.ac.in"}

            # 1. Missing forwarding headers (empty dict)
            rate_limiter.reset()
            res1 = proxy_client.post("/api/auth/reset-link", json=payload, headers={})
            self.assertEqual(res1.status_code, 200)
            self.assertTrue(any("192.0.2.1" in k for k in rate_limiter.requests.keys()))

            # 2. Empty string X-Forwarded-For
            rate_limiter.reset()
            res2 = proxy_client.post("/api/auth/reset-link", json=payload, headers={"x-forwarded-for": ""})
            self.assertEqual(res2.status_code, 200)
            self.assertTrue(any("192.0.2.1" in k for k in rate_limiter.requests.keys()))

            # 3. Comma delimiters without IPs
            rate_limiter.reset()
            res3 = proxy_client.post("/api/auth/reset-link", json=payload, headers={"x-forwarded-for": ",,, ,  "})
            self.assertEqual(res3.status_code, 200)
            self.assertTrue(any("192.0.2.1" in k for k in rate_limiter.requests.keys()))

            # 4. Non-IP alphanumeric text
            rate_limiter.reset()
            res4 = proxy_client.post("/api/auth/reset-link", json=payload, headers={"x-forwarded-for": "not-an-ip-address"})
            self.assertEqual(res4.status_code, 200)
            self.assertTrue(any("192.0.2.1" in k for k in rate_limiter.requests.keys()))

            # 5. Invalid IPv4 octets
            rate_limiter.reset()
            res5 = proxy_client.post("/api/auth/reset-link", json=payload, headers={"x-forwarded-for": "999.999.999.999"})
            self.assertEqual(res5.status_code, 200)
            self.assertTrue(any("192.0.2.1" in k for k in rate_limiter.requests.keys()))

    @patch("app.main.httpx.AsyncClient.post")
    def test_rate_limiting_redis_pipeline_incr_success_expire_failure(self, mock_post):
        """Verify: INCR success with EXPIRE failure in Redis pipeline triggers safe fallback to memory limiter"""
        from app.main import rate_limiter
        rate_limiter.reset()

        # Mock Redis returning INCR success, but EXPIRE failure
        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.return_value = [{"result": 1}, {"error": "ERR syntax error in expire"}]
        mock_post.return_value = mock_resp

        headers = {"x-forwarded-for": "198.51.100.105"}
        payload = {"email": "student@kgkite.ac.in"}

        with patch.dict(os.environ, {
            "UPSTASH_REDIS_REST_URL": "https://fake-redis.upstash.io",
            "UPSTASH_REDIS_REST_TOKEN": "faketoken"
        }):
            # Requests below memory limit succeed via fallback
            for _ in range(5):
                res = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
                self.assertEqual(res.status_code, 200)

            # Exceeding memory fallback limit returns 429
            res_exceeded = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res_exceeded.status_code, 429)

    @patch("app.main.httpx.AsyncClient.post")
    def test_rate_limiting_redis_pipeline_malformed_second_result(self, mock_post):
        """Verify: Redis pipeline with malformed, non-int or missing EXPIRE result safely falls back to memory limit"""
        from app.main import rate_limiter
        rate_limiter.reset()

        headers = {"x-forwarded-for": "198.51.100.110"}
        payload = {"email": "student@kgkite.ac.in"}

        with patch.dict(os.environ, {
            "UPSTASH_REDIS_REST_URL": "https://fake-redis.upstash.io",
            "UPSTASH_REDIS_REST_TOKEN": "faketoken"
        }):
            # Scenario 1: Malformed second result non-integer
            mock_resp = MagicMock()
            mock_resp.status_code = 200
            mock_resp.json.return_value = [{"result": 1}, {"result": "not_an_int"}]
            mock_post.return_value = mock_resp
            res1 = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res1.status_code, 200)

            # Scenario 2: Null second result
            mock_resp.json.return_value = [{"result": 1}, {"result": None}]
            res2 = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res2.status_code, 200)

            # Scenario 3: EXPIRE result 0 (unconfirmed expiry)
            mock_resp.json.return_value = [{"result": 1}, {"result": 0}]
            res3 = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res3.status_code, 200)

            # Scenario 4: Error in first result
            mock_resp.json.return_value = [{"error": "ERR INCR failed"}, {"result": 1}]
            res4 = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res4.status_code, 200)

            # Request 5 at memory limit
            res5 = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res5.status_code, 200)

            # Request 6 exceeds memory fallback limit -> 429
            res6 = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res6.status_code, 429)

    @patch("app.main.httpx.AsyncClient.post")
    def test_rate_limiting_redis_normal_expiry_behavior(self, mock_post):
        """Verify: normal Redis pipeline results with both INCR and EXPIRE results valid"""
        from app.main import rate_limiter
        rate_limiter.reset()

        headers = {"x-forwarded-for": "198.51.100.115"}
        payload = {"email": "student@kgkite.ac.in"}

        with patch.dict(os.environ, {
            "UPSTASH_REDIS_REST_URL": "https://fake-redis.upstash.io",
            "UPSTASH_REDIS_REST_TOKEN": "faketoken"
        }):
            # 1. Below limit: INCR=1, EXPIRE=1
            mock_resp = MagicMock()
            mock_resp.status_code = 200
            mock_resp.json.return_value = [{"result": 1}, {"result": 1}]
            mock_post.return_value = mock_resp

            res1 = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res1.status_code, 200)

            # 2. Exceeded limit: INCR=6 > 5, EXPIRE=1
            mock_resp.json.return_value = [{"result": 6}, {"result": 1}]
            res_exceeded = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res_exceeded.status_code, 429)

    @patch("app.main.httpx.AsyncClient.post")
    def test_rate_limiting_upstash_rest_api_eval_format_and_flow(self, mock_post):
        """Verify: exact Upstash REST API EVAL request format, atomic script execution, and failure recovery"""
        from app.main import rate_limiter, check_redis_rate_limit
        rate_limiter.reset()

        with patch.dict(os.environ, {
            "UPSTASH_REDIS_REST_URL": "https://fake-redis.upstash.io",
            "UPSTASH_REDIS_REST_TOKEN": "faketoken"
        }):
            # 1. Verify exact request format sent to Upstash pipeline
            mock_resp = MagicMock()
            mock_resp.status_code = 200
            mock_resp.json.return_value = [{"result": 1}]
            mock_post.return_value = mock_resp

            import asyncio
            result_1 = asyncio.run(check_redis_rate_limit("198.51.100.1:/api/auth/reset-link", 5, 60))
            self.assertTrue(result_1)

            # Verify call format: EVAL, script, 1, key, "60"
            call_args = mock_post.call_args
            self.assertEqual(call_args.args[0], "https://fake-redis.upstash.io/pipeline")
            headers = call_args.kwargs["headers"]
            self.assertEqual(headers["Authorization"], "Bearer faketoken")
            json_body = call_args.kwargs["json"]
            self.assertEqual(len(json_body), 1)
            eval_cmd = json_body[0]
            self.assertEqual(eval_cmd[0], "EVAL")
            self.assertIn("local current = redis.call('INCR', KEYS[1])", eval_cmd[1])
            self.assertIn("if current == 1 then", eval_cmd[1])
            self.assertIn("local ok = redis.call('EXPIRE', KEYS[1], ARGV[1])", eval_cmd[1])
            self.assertEqual(eval_cmd[2], 1)
            self.assertEqual(eval_cmd[3], "rate:198.51.100.1:/api/auth/reset-link")
            self.assertEqual(eval_cmd[4], "60")

            # 2. Subsequent requests incrementing counter below limit
            mock_resp.json.return_value = [{"result": 2}]
            result_2 = asyncio.run(check_redis_rate_limit("198.51.100.1:/api/auth/reset-link", 5, 60))
            self.assertTrue(result_2)

            # 3. Request exceeding limit returns False (triggers 429)
            mock_resp.json.return_value = [{"result": 6}]
            result_exceeded = asyncio.run(check_redis_rate_limit("198.51.100.1:/api/auth/reset-link", 5, 60))
            self.assertFalse(result_exceeded)

            # 4. Lua execution failure (EXPIRE_FAILED) safely returns None (activates fallback)
            mock_resp.json.return_value = [{"error": "EXPIRE_FAILED"}]
            result_failed = asyncio.run(check_redis_rate_limit("198.51.100.1:/api/auth/reset-link", 5, 60))
            self.assertIsNone(result_failed)

            # 5. Malformed response safely returns None
            mock_resp.json.return_value = [{"result": "not_an_int"}]
            result_malformed = asyncio.run(check_redis_rate_limit("198.51.100.1:/api/auth/reset-link", 5, 60))
            self.assertIsNone(result_malformed)

    def test_rate_limiting_redis_expiry_not_extended_by_subsequent_requests(self):
        """Verify: Redis Lua script sets expiry ONLY on first increment and does NOT extend it on subsequent requests"""
        class MockRedisEngine:
            """Simulates Redis engine behavior when executing the atomic rate-limiting Lua script"""
            def __init__(self):
                self.keys = {}
                self.ttls = {}
                self.expire_calls = []
                self.incr_calls = []

            def incr(self, key):
                self.incr_calls.append(key)
                self.keys[key] = self.keys.get(key, 0) + 1
                return self.keys[key]

            def expire(self, key, seconds):
                self.expire_calls.append((key, seconds))
                if key in self.keys:
                    self.ttls[key] = seconds
                    return 1
                return 0

            def eval_rate_limit_script(self, key, window):
                # Exact reproduction of Lua script logic:
                # local current = redis.call('INCR', KEYS[1])
                # if current == 1 then
                #   local ok = redis.call('EXPIRE', KEYS[1], ARGV[1])
                #   if ok ~= 1 then return redis.error_reply('EXPIRE_FAILED') end
                # end
                # return current
                current = self.incr(key)
                if current == 1:
                    ok = self.expire(key, window)
                    if ok != 1:
                        return {"error": "EXPIRE_FAILED"}
                return {"result": current}

        engine = MockRedisEngine()
        key = "rate:198.51.100.2:/api/auth/reset-link"
        window = 60

        # Request 1 (first request): key is created, current=1 -> EXPIRE IS CALLED
        res1 = engine.eval_rate_limit_script(key, window)
        self.assertEqual(res1["result"], 1)
        self.assertEqual(len(engine.expire_calls), 1)
        self.assertEqual(engine.expire_calls[0], (key, 60))
        self.assertEqual(engine.ttls[key], 60)

        # Simulate 15 seconds passing (TTL decays from 60 to 45)
        engine.ttls[key] = 45

        # Request 2: current=2 -> EXPIRE IS NOT CALLED! Expiry is NOT extended!
        res2 = engine.eval_rate_limit_script(key, window)
        self.assertEqual(res2["result"], 2)
        self.assertEqual(len(engine.expire_calls), 1, "EXPIRE must NOT be called on subsequent requests")
        self.assertEqual(engine.ttls[key], 45, "TTL must NOT be reset to 60 on subsequent requests")

        # Simulate 20 more seconds passing (TTL decays from 45 to 25)
        engine.ttls[key] = 25

        # Request 3: current=3 -> EXPIRE IS NOT CALLED! Expiry is NOT extended!
        res3 = engine.eval_rate_limit_script(key, window)
        self.assertEqual(res3["result"], 3)
        self.assertEqual(len(engine.expire_calls), 1, "EXPIRE must NOT be called on subsequent requests")
        self.assertEqual(engine.ttls[key], 25, "TTL must NOT be reset to 60 on subsequent requests")

        # Test failure scenario: if EXPIRE returns 0, script returns EXPIRE_FAILED
        engine_fail = MockRedisEngine()
        engine_fail.expire = lambda k, s: 0  # EXPIRE fails
        res_fail = engine_fail.eval_rate_limit_script(key, window)
        self.assertEqual(res_fail, {"error": "EXPIRE_FAILED"})

    @patch("app.main.httpx.AsyncClient.post")
    def test_rate_limiting_redis_expire_result_strict_validation(self, mock_post):
        """Verify: Redis EXPIRE result 1 is treated as success, while 0, null, 'OK', or error activates fallback"""
        from app.main import check_redis_rate_limit
        import asyncio

        with patch.dict(os.environ, {
            "UPSTASH_REDIS_REST_URL": "https://fake-redis.upstash.io",
            "UPSTASH_REDIS_REST_TOKEN": "faketoken"
        }):
            mock_resp = MagicMock()
            mock_resp.status_code = 200
            mock_post.return_value = mock_resp

            # 1. EXPIRE result 1 -> SUCCESS (True)
            mock_resp.json.return_value = [{"result": 1}, {"result": 1}]
            self.assertTrue(asyncio.run(check_redis_rate_limit("test_key", 5, 60)))

            # 2. EXPIRE result 0 (failed to set TTL) -> FAILURE (None)
            mock_resp.json.return_value = [{"result": 1}, {"result": 0}]
            self.assertIsNone(asyncio.run(check_redis_rate_limit("test_key", 5, 60)))

            # 3. EXPIRE result None -> FAILURE (None)
            mock_resp.json.return_value = [{"result": 1}, {"result": None}]
            self.assertIsNone(asyncio.run(check_redis_rate_limit("test_key", 5, 60)))

            # 4. EXPIRE result string "OK" -> FAILURE (strictly requires int 1)
            mock_resp.json.return_value = [{"result": 1}, {"result": "OK"}]
            self.assertIsNone(asyncio.run(check_redis_rate_limit("test_key", 5, 60)))

            # 5. Empty list response -> FAILURE (None)
            mock_resp.json.return_value = []
            self.assertIsNone(asyncio.run(check_redis_rate_limit("test_key", 5, 60)))

            # 6. EXPIRE error dict -> FAILURE (None)
            mock_resp.json.return_value = [{"result": 1}, {"error": "ERR syntax error"}]
            self.assertIsNone(asyncio.run(check_redis_rate_limit("test_key", 5, 60)))

    def test_rate_limiting_fixed_window_boundary_reset(self):
        """Verify: fixed-window boundary reset allows new requests once the window duration has passed"""
        from app.main import rate_limiter
        rate_limiter.reset()

        headers = {"x-forwarded-for": "198.51.100.125"}
        payload = {"email": "student@kgkite.ac.in"}

        initial_time = 1000000.0

        with patch("app.main.time.time", return_value=initial_time):
            # Exhaust limit of 5 requests within window [t, t+60]
            for _ in range(5):
                res = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
                self.assertEqual(res.status_code, 200)

            # 6th request within window is blocked with 429
            res_blocked = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res_blocked.status_code, 429)
            self.assertIn("Retry-After", res_blocked.headers)

        # Advance time by 61 seconds (crossing the 60-second window boundary)
        with patch("app.main.time.time", return_value=initial_time + 61.0):
            # Window has reset: request is accepted with HTTP 200!
            res_reset = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res_reset.status_code, 200, "Window boundary reset must allow new requests")

    @patch("app.main.httpx.AsyncClient.post")
    def test_rate_limiting_redis_http_500_fallback(self, mock_post):
        """Verify: Redis returning HTTP 500 falls back to memory sliding window cleanly"""
        mock_resp = MagicMock()
        mock_resp.status_code = 500
        mock_resp.text = "Internal Upstash Server Error"
        mock_post.return_value = mock_resp

        from app.main import rate_limiter
        rate_limiter.reset()

        headers = {"x-forwarded-for": "198.51.100.90"}
        payload = {"email": "student@kgkite.ac.in"}

        with patch.dict(os.environ, {
            "UPSTASH_REDIS_REST_URL": "https://fake-redis.upstash.io",
            "UPSTASH_REDIS_REST_TOKEN": "faketoken"
        }):
            for _ in range(5):
                res = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
                self.assertEqual(res.status_code, 200)

            res_exceeded = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res_exceeded.status_code, 429)

    @patch("app.main.httpx.AsyncClient.post")
    def test_rate_limiting_redis_malformed_json_fallback(self, mock_post):
        """Verify: Redis returning malformed response falls back to memory sliding window cleanly"""
        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.side_effect = json.JSONDecodeError("Expecting value", "doc", 0)
        mock_post.return_value = mock_resp

        from app.main import rate_limiter
        rate_limiter.reset()

        headers = {"x-forwarded-for": "198.51.100.95"}
        payload = {"email": "student@kgkite.ac.in"}

        with patch.dict(os.environ, {
            "UPSTASH_REDIS_REST_URL": "https://fake-redis.upstash.io",
            "UPSTASH_REDIS_REST_TOKEN": "faketoken"
        }):
            for _ in range(5):
                res = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
                self.assertEqual(res.status_code, 200)

            res_exceeded = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res_exceeded.status_code, 429)

    @patch("app.main.httpx.AsyncClient.post")
    def test_rate_limiting_redis_timeout(self, mock_post):
        """Verify: Redis timeout (>3.0s) triggers memory fallback and returns 429 when limit is exceeded"""
        mock_post.side_effect = httpx.TimeoutException("Upstash Redis connection timed out")
        from app.main import rate_limiter
        rate_limiter.reset()

        headers = {"x-forwarded-for": "198.51.100.120"}
        payload = {"email": "student@kgkite.ac.in"}

        with patch.dict(os.environ, {
            "UPSTASH_REDIS_REST_URL": "https://slow-redis.upstash.io",
            "UPSTASH_REDIS_REST_TOKEN": "faketoken"
        }):
            for _ in range(5):
                res = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
                self.assertEqual(res.status_code, 200)

            res_exceeded = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res_exceeded.status_code, 429)
            self.assertIn("Retry-After", res_exceeded.headers)

    @patch("app.main.httpx.AsyncClient.post")
    def test_rate_limiting_redis_authentication_failure(self, mock_post):
        """Verify: Redis HTTP 401/403 auth failure falls back to memory sliding window and enforces 429"""
        mock_resp = MagicMock()
        mock_resp.status_code = 401
        mock_resp.text = "Unauthorized"
        mock_post.return_value = mock_resp

        from app.main import rate_limiter
        rate_limiter.reset()

        headers = {"x-forwarded-for": "198.51.100.130"}
        payload = {"email": "student@kgkite.ac.in"}

        with patch.dict(os.environ, {
            "UPSTASH_REDIS_REST_URL": "https://fake-redis.upstash.io",
            "UPSTASH_REDIS_REST_TOKEN": "expired_token"
        }):
            for _ in range(5):
                res = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
                self.assertEqual(res.status_code, 200)

            res_exceeded = self.client.post("/api/auth/reset-link", json=payload, headers=headers)
            self.assertEqual(res_exceeded.status_code, 429)

    def test_rate_limiter_health_endpoint_observability(self):
        """Verify: /api/health exposes rate_limiter mode without disclosing secrets"""
        res = self.client.get("/api/health")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("rate_limiter", data)
        self.assertIn("mode", data["rate_limiter"])
        self.assertIn("distributed", data["rate_limiter"])
        # Confirm no credentials leaked
        self.assertNotIn("token", str(data).lower())
        self.assertNotIn("password", str(data).lower())
        self.assertNotIn("secret", str(data).lower())

    @patch("app.main.httpx.AsyncClient.post")
    def test_rate_limiting_redis_health_ping_validation_variations(self, mock_post):
        """Verify: /api/health strictly validates PING response structure, types, errors, timeouts, and auth failures"""
        headers = {"UPSTASH_REDIS_REST_URL": "https://active-db.upstash.io", "UPSTASH_REDIS_REST_TOKEN": "secret_token_123"}

        with patch.dict(os.environ, headers):
            # 1. Normal PONG response
            mock_resp = MagicMock()
            mock_resp.status_code = 200
            mock_resp.json.return_value = [{"result": "PONG"}]
            mock_post.return_value = mock_resp
            res_pong = self.client.get("/api/health")
            data_pong = res_pong.json()["rate_limiter"]
            self.assertTrue(data_pong["operational"])
            self.assertTrue(data_pong["distributed"])
            self.assertFalse(data_pong["fallback_active"])

            # 2. Malformed JSON
            mock_resp.json.side_effect = json.JSONDecodeError("err", "doc", 0)
            res_json_err = self.client.get("/api/health")
            data_json_err = res_json_err.json()["rate_limiter"]
            self.assertFalse(data_json_err["operational"])
            self.assertTrue(data_json_err["fallback_active"])

            # 3. Empty list []
            mock_resp.json.side_effect = None
            mock_resp.json.return_value = []
            res_empty = self.client.get("/api/health")
            self.assertFalse(res_empty.json()["rate_limiter"]["operational"])

            # 4. Unexpected result type (e.g. integer 123 instead of str "PONG")
            mock_resp.json.return_value = [{"result": 123}]
            res_type = self.client.get("/api/health")
            self.assertFalse(res_type.json()["rate_limiter"]["operational"])

            # 5. Null result [{"result": None}]
            mock_resp.json.return_value = [{"result": None}]
            res_null = self.client.get("/api/health")
            self.assertFalse(res_null.json()["rate_limiter"]["operational"])

            # 6. Redis error result [{"error": "WRONGPASS"}]
            mock_resp.json.return_value = [{"error": "WRONGPASS"}]
            res_err = self.client.get("/api/health")
            self.assertFalse(res_err.json()["rate_limiter"]["operational"])

            # 7. Dict instead of list {"result": "PONG"}
            mock_resp.json.return_value = {"result": "PONG"}
            res_dict = self.client.get("/api/health")
            self.assertFalse(res_dict.json()["rate_limiter"]["operational"])

            # 8. Auth error HTTP 401
            mock_resp.status_code = 401
            res_401 = self.client.get("/api/health")
            self.assertFalse(res_401.json()["rate_limiter"]["operational"])
            self.assertEqual(res_401.json()["rate_limiter"]["reason"], "authentication_failed")

            # 9. Timeout
            mock_post.side_effect = httpx.TimeoutException("Ping timed out")
            res_timeout = self.client.get("/api/health")
            self.assertFalse(res_timeout.json()["rate_limiter"]["operational"])
            self.assertEqual(res_timeout.json()["rate_limiter"]["reason"], "timeout")

            # 10. Connection error
            mock_post.side_effect = httpx.ConnectError("Connection refused")
            res_conn = self.client.get("/api/health")
            self.assertFalse(res_conn.json()["rate_limiter"]["operational"])
            self.assertEqual(res_conn.json()["rate_limiter"]["reason"], "connection_error")

            # Confirm no credentials leaked anywhere
            self.assertNotIn("secret_token_123", str(res_conn.json()))

    def test_send_otp_validation_and_domain_restriction(self):
        # 1. Missing fields
        res1 = self.client.post("/api/auth/otp", json={})
        self.assertEqual(res1.status_code, 400)

        # 2. Non-institutional email rejected (open relay prevention)
        res2 = self.client.post("/api/auth/otp", json={"email": "attacker@gmail.com", "code": "123456"})
        self.assertEqual(res2.status_code, 400)
        self.assertIn("restricted to institutional", res2.json()["detail"])

        # 3. Invalid code format / HTML injection attempt
        res3 = self.client.post("/api/auth/otp", json={"email": "student@kgkite.ac.in", "code": "<script>alert(1)</script>"})
        self.assertEqual(res3.status_code, 400)
        self.assertIn("6-digit numeric code", res3.json()["detail"])

        # 4. Non-6-digit code
        res4 = self.client.post("/api/auth/otp", json={"email": "student@kgkite.ac.in", "code": "1234"})
        self.assertEqual(res4.status_code, 400)
        self.assertIn("6-digit numeric code", res4.json()["detail"])

        # 5. Valid institutional email and 6-digit code accepted
        from app.main import RATE_LIMIT_REQUESTS
        RATE_LIMIT_REQUESTS.clear()
        res5 = self.client.post("/api/auth/otp", json={"email": "student@kgkite.ac.in", "code": "654321"})
        self.assertEqual(res5.status_code, 200)
        self.assertEqual(res5.json()["status"], "success")

    def test_otp_verification_and_single_use(self):
        from app.main import RATE_LIMIT_REQUESTS
        RATE_LIMIT_REQUESTS.clear()
        # 1. Send OTP to generate entry in otp_verifications
        email = "unique-otp-student@kgkite.ac.in"
        res = self.client.post("/api/auth/otp", json={"email": email, "code": "789123"})
        self.assertEqual(res.status_code, 200)

        # 2. Invalid code format
        res_inv = self.client.post("/api/auth/otp/verify", json={"email": email, "code": "abc"})
        self.assertEqual(res_inv.status_code, 400)

        # 3. Incorrect code
        res_wrong = self.client.post("/api/auth/otp/verify", json={"email": email, "code": "000000"})
        self.assertEqual(res_wrong.status_code, 400)
        self.assertIn("Invalid verification code", res_wrong.json()["detail"])

        # 4. Correct code verifies successfully
        res_ok = self.client.post("/api/auth/otp/verify", json={"email": email, "code": "789123"})
        self.assertEqual(res_ok.status_code, 200)
        self.assertEqual(res_ok.json()["status"], "success")

        # 5. Single-use enforcement: reusing the same OTP must be rejected
        res_replay = self.client.post("/api/auth/otp/verify", json={"email": email, "code": "789123"})
        self.assertEqual(res_replay.status_code, 400)
        self.assertIn("no active verification code", res_replay.json()["detail"].lower())

    def test_send_otp_db_failure_fails_closed(self):
        with patch("app.main.db_execute", side_effect=Exception("D1 connection lost")):
            res = self.client.post("/api/auth/otp", json={"email": "fail-db@kgkite.ac.in", "code": "123456"})
            self.assertEqual(res.status_code, 500)
            self.assertIn("Database persistence failed", res.json()["detail"])

    def test_inventory_invariants_enforcement(self):
        self.mock_user["role"] = "admin"

        # 1. Negative total_stock rejected
        res_neg = self.client.post("/api/components", json={
            "name": "Negative Component",
            "total_stock": -5,
            "available_stock": -5
        })
        self.assertEqual(res_neg.status_code, 400)
        self.assertIn("cannot be negative", res_neg.json()["detail"].lower())

        # 2. available_stock > total_stock rejected
        res_oversell = self.client.post("/api/components", json={
            "name": "Oversell Component",
            "total_stock": 10,
            "available_stock": 15
        })
        self.assertEqual(res_oversell.status_code, 400)
        self.assertIn("cannot exceed", res_oversell.json()["detail"].lower())

    def test_return_state_enforcement(self):
        self.mock_user["role"] = "student"
        self.mock_user["uid"] = "stud-pending-1"

        # 1. return-request on a pending request must be rejected
        with patch("app.main.db_query") as mock_query:
            mock_query.return_value = [{
                "id": "req-pending-1", "student_id": "stud-pending-1", "component_id": "comp-1",
                "quantity": 1, "status": "pending", "name": "ESP32"
            }]
            res = self.client.post("/api/requests/req-pending-1/return-request", json={"notes": "Return pending"})
            self.assertEqual(res.status_code, 400)
            self.assertIn("only approved requests", res.json()["detail"].lower())

        # 2. return-process on a pending request must be rejected
        self.mock_user["role"] = "faculty"
        with patch("app.main.db_query") as mock_query:
            mock_query.return_value = [{
                "id": "req-pending-1", "student_id": "stud-pending-1", "component_id": "comp-1",
                "quantity": 1, "status": "pending", "component_name": "ESP32", "total_stock": 10,
                "available_stock": 10, "email": "student@kgkite.ac.in", "full_name": "Student Name"
            }]
            res = self.client.post("/api/requests/req-pending-1/return-process", json={"notes": "Process pending"})
            self.assertEqual(res.status_code, 400)
            self.assertIn("only active loans can be returned", res.json()["detail"].lower())

    def test_report_date_range_validation(self):
        self.mock_user["role"] = "admin"

        # 1. from_date > to_date rejected
        res_inverted = self.client.get("/api/admin/reports/download-csv?from_date=2026-12-31&to_date=2026-01-01")
        self.assertEqual(res_inverted.status_code, 400)
        self.assertIn("cannot be later than", res_inverted.json()["detail"])

        # 2. Invalid date format rejected
        res_invalid = self.client.get("/api/admin/reports/download-csv?from_date=invalid-date")
        self.assertEqual(res_invalid.status_code, 400)
        self.assertIn("Invalid from_date format", res_invalid.json()["detail"])

        # 3. Valid date range returns utf-8 CSV with BOM
        with patch("app.main.fetch_filtered_report_data") as mock_fetch:
            mock_fetch.return_value = ([], [])
            res_csv = self.client.get("/api/admin/reports/download-csv?from_date=2026-01-01&to_date=2026-01-31")
            self.assertEqual(res_csv.status_code, 200)
            self.assertTrue(res_csv.content.startswith(b'\xef\xbb\xbf'))  # utf-8-sig BOM

    def test_admin_sql_query_endpoint_removed_and_auth_me_own_profile_only(self):
        """Phase 2: /api/query is removed; GET /api/auth/me returns only the authenticated caller's own profile."""
        import asyncio

        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('me-stu', 'fb-me-stu', 'mestu@kgkite.ac.in', 'Me Student', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('me-adm', 'fb-me-adm', 'meadm@kgkite.ac.in', 'Me Admin', 'admin', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('me-inact', 'fb-me-inact', 'meinact@kgkite.ac.in', 'Me Inactive', 'student', 0)")
        asyncio.run(seed())

        # 1. /api/query is completely removed even for Admin
        app.dependency_overrides.clear()
        self.assertIn(self.client.post("/api/query", json={"sql": "SELECT 1"}).status_code, (404, 405))
        app.dependency_overrides[get_current_user] = lambda: {"uid": "me-adm", "firebase_uid": "fb-me-adm", "role": "admin"}
        self.assertIn(self.client.post("/api/query", json={"sql": "SELECT 1 as val", "args": []}).status_code, (404, 405))

        # 2. Unauthenticated GET /api/auth/me returns 401
        app.dependency_overrides.clear()
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)

        # 3. Student retrieves only their own profile (even if ?id=me-adm is passed)
        app.dependency_overrides[get_current_user] = lambda: {"uid": "me-stu", "firebase_uid": "fb-me-stu", "role": "student"}
        res_stu = self.client.get("/api/auth/me?id=me-adm")
        self.assertEqual(res_stu.status_code, 200)
        self.assertEqual(res_stu.json()["id"], "me-stu")
        self.assertEqual(res_stu.json()["role"], "student")

        # 4. Admin retrieves only their own profile (cannot retrieve another user's profile via /api/auth/me)
        app.dependency_overrides[get_current_user] = lambda: {"uid": "me-adm", "firebase_uid": "fb-me-adm", "role": "admin"}
        res_adm = self.client.get("/api/auth/me?id=me-stu")
        self.assertEqual(res_adm.status_code, 200)
        self.assertEqual(res_adm.json()["id"], "me-adm")
        self.assertEqual(res_adm.json()["role"], "admin")

        # 5. Inactive user returns 403
        app.dependency_overrides[get_current_user] = lambda: {"uid": "me-inact", "firebase_uid": "fb-me-inact", "role": "student"}
        self.assertEqual(self.client.get("/api/auth/me").status_code, 403)

        # 6. Missing profile returns 404
        app.dependency_overrides[get_current_user] = lambda: {"uid": "me-missing", "firebase_uid": "fb-me-missing", "role": "student"}
        self.assertEqual(self.client.get("/api/auth/me").status_code, 404)

    def test_phase2_1_admin_profiles_listing_and_workflows(self):
        """Phase 2.1: GET /api/admin/profiles enforces Admin-only access, returns an array, and works across create/delete workflows."""
        import asyncio

        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p21-stu', 'fb-p21-stu', 'p21stu@kgkite.ac.in', 'P21 Student', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p21-fac', 'fb-p21-fac', 'p21fac@kgkite.ac.in', 'P21 Faculty', 'faculty', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p21-adm', 'fb-p21-adm', 'p21adm@kgkite.ac.in', 'P21 Admin', 'admin', 1)")
        asyncio.run(seed())

        # 1. Unauthenticated -> 401
        app.dependency_overrides.clear()
        self.assertEqual(self.client.get("/api/admin/profiles").status_code, 401)

        # 2. Student -> 403
        app.dependency_overrides[get_current_user] = lambda: {"uid": "p21-stu", "firebase_uid": "fb-p21-stu", "role": "student"}
        self.assertEqual(self.client.get("/api/admin/profiles").status_code, 403)

        # 3. Faculty -> 403
        app.dependency_overrides[get_current_user] = lambda: {"uid": "p21-fac", "firebase_uid": "fb-p21-fac", "role": "faculty"}
        self.assertEqual(self.client.get("/api/admin/profiles").status_code, 403)

        # 4. Admin -> 200 and returns list/array of profiles
        app.dependency_overrides[get_current_user] = lambda: {"uid": "p21-adm", "firebase_uid": "fb-p21-adm", "role": "admin"}
        res_adm = self.client.get("/api/admin/profiles")
        self.assertEqual(res_adm.status_code, 200)
        profiles_list = res_adm.json()
        self.assertIsInstance(profiles_list, list)
        ids = {p["id"] for p in profiles_list}
        self.assertTrue({"p21-stu", "p21-fac", "p21-adm"}.issubset(ids))

        # 5. /api/auth/me still returns only caller's own profile (dict, not list)
        res_me = self.client.get("/api/auth/me")
        self.assertEqual(res_me.status_code, 200)
        self.assertIsInstance(res_me.json(), dict)
        self.assertEqual(res_me.json()["id"], "p21-adm")

        # 6. Create + Delete workflows still return an array from GET /api/admin/profiles
        mock_fb_user = MagicMock()
        mock_fb_user.uid = "fb-p21-new"
        mock_fs = MagicMock()
        mock_doc = MagicMock()
        mock_snap = MagicMock()
        mock_snap.exists = True
        mock_snap.to_dict.return_value = {
            "id": "p21-new",
            "firebase_uid": "fb-p21-new",
            "role": "student",
            "is_active": True,
        }
        mock_doc.get.return_value = mock_snap
        mock_fs.collection.return_value.document.return_value = mock_doc

        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user"), \
             patch("app.main.firebase_auth.revoke_refresh_tokens"), \
             patch("app.main._get_firestore_client", return_value=mock_fs):
            res_create = self.client.post("/api/profiles/sync", json={
                "id": "p21-new",
                "firebase_uid": "fb-p21-new",
                "email": "p21new@kgkite.ac.in",
                "full_name": "P21 New",
                "role": "student",
                "is_active": True,
            })
            self.assertEqual(res_create.status_code, 200)
            res_after_create = self.client.get("/api/admin/profiles")
            self.assertEqual(res_after_create.status_code, 200)
            self.assertIsInstance(res_after_create.json(), list)
            self.assertIn("p21-new", {p["id"] for p in res_after_create.json()})

            res_del = self.client.delete("/api/profiles/p21-new")
            self.assertEqual(res_del.status_code, 200)
            res_after_del = self.client.get("/api/admin/profiles")
            self.assertEqual(res_after_del.status_code, 200)
            self.assertIsInstance(res_after_del.json(), list)
            self.assertNotIn("p21-new", {p["id"] for p in res_after_del.json()})

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_14_provision_firestore_profile_create_only_safety(self):
        """Phase 4.14: _provision_firestore_profile uses atomic create-only writes and never overwrites conflicting canonical docs."""
        import asyncio
        from fastapi import HTTPException
        from app.main import ACCOUNT_SYNC_RETRY_STATE, _provision_firestore_profile

        class AlreadyExists(Exception):
            pass

        async def run_all():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, department, institution) VALUES ('p414-ok', 'fb-p414-ok', 'ok414@kgkite.ac.in', 'P414 Ok', 'student', 1, 'CSE', 'KGiSL')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p414-inact', 'fb-p414-inact', 'inact414@kgkite.ac.in', 'P414 Inact', 'student', 0)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p414-nouid', NULL, 'nouid414@kgkite.ac.in', 'P414 NoUid', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p414-fail', 'fb-p414-fail', 'fail414@kgkite.ac.in', 'P414 Fail', 'faculty', 1)")

            def make_fs_mock(existing_doc=None, create_side_effect=None):
                fs = MagicMock()
                doc_ref = MagicMock()
                snap = MagicMock()
                snap.exists = existing_doc is not None
                snap.to_dict.return_value = existing_doc
                doc_ref.get.return_value = snap
                if create_side_effect is not None:
                    doc_ref.create.side_effect = create_side_effect
                fs.collection.return_value.document.return_value = doc_ref
                return fs, doc_ref

            with patch("app.main.firebase_admin._apps", {"default": True}):
                # 1. New canonical document creation (create() called, set() NOT called, no legacy extra keys)
                fs1, ref1 = make_fs_mock()
                with patch("app.main._get_firestore_client", return_value=fs1):
                    await _provision_firestore_profile({
                        "id": "p414-ok", "firebase_uid": "fb-p414-ok", "email": "ok414@kgkite.ac.in",
                        "full_name": "P414 Ok", "role": "student", "is_active": 1, "year_of_study": "3rd Year",
                    })
                ref1.create.assert_called_once()
                ref1.set.assert_not_called()
                created_payload = ref1.create.call_args[0][0]
                self.assertEqual(created_payload["id"], "p414-ok")
                self.assertEqual(created_payload["firebase_uid"], "fb-p414-ok")
                self.assertIs(created_payload["is_active"], True)
                self.assertNotIn("year_of_study", created_payload)

                # 2. AlreadyExists with matching identity -> idempotent success, no overwrite
                fs2, ref2 = make_fs_mock(
                    existing_doc={"id": "p414-ok", "firebase_uid": "fb-p414-ok", "email": "ok414@kgkite.ac.in", "role": "student", "is_active": True},
                    create_side_effect=AlreadyExists("exists"),
                )
                with patch("app.main._get_firestore_client", return_value=fs2):
                    await _provision_firestore_profile({"id": "p414-ok", "firebase_uid": "fb-p414-ok"})
                ref2.set.assert_not_called()
                row_ok = (await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p414-ok'"))[0]
                self.assertEqual(row_ok["auth_sync_status"], "synced")

                # 3. AlreadyExists with different UID -> 409, no overwrite
                fs3, ref3 = make_fs_mock(
                    existing_doc={"id": "p414-ok", "firebase_uid": "fb-OTHER", "role": "student", "is_active": True},
                    create_side_effect=AlreadyExists("exists"),
                )
                with patch("app.main._get_firestore_client", return_value=fs3):
                    with self.assertRaises(HTTPException) as ctx3:
                        await _provision_firestore_profile({"id": "p414-ok", "firebase_uid": "fb-p414-ok"})
                self.assertEqual(ctx3.exception.status_code, 409)
                ref3.set.assert_not_called()

                # 4. AlreadyExists with different D1 profile ID -> 409, no overwrite
                fs4, ref4 = make_fs_mock(
                    existing_doc={"id": "other-d1-id", "firebase_uid": "fb-p414-ok", "role": "student", "is_active": True},
                    create_side_effect=AlreadyExists("exists"),
                )
                with patch("app.main._get_firestore_client", return_value=fs4):
                    with self.assertRaises(HTTPException) as ctx4:
                        await _provision_firestore_profile({"id": "p414-ok", "firebase_uid": "fb-p414-ok"})
                self.assertEqual(ctx4.exception.status_code, 409)
                ref4.set.assert_not_called()

                # 5. AlreadyExists with different role -> 409, no overwrite
                fs5, ref5 = make_fs_mock(
                    existing_doc={"id": "p414-ok", "firebase_uid": "fb-p414-ok", "role": "admin", "is_active": True},
                    create_side_effect=AlreadyExists("exists"),
                )
                with patch("app.main._get_firestore_client", return_value=fs5):
                    with self.assertRaises(HTTPException) as ctx5:
                        await _provision_firestore_profile({"id": "p414-ok", "firebase_uid": "fb-p414-ok"})
                self.assertEqual(ctx5.exception.status_code, 409)
                ref5.set.assert_not_called()

                # 6. Inactive D1 profile -> skipped without touching Firestore
                fs6, ref6 = make_fs_mock()
                with patch("app.main._get_firestore_client", return_value=fs6):
                    await _provision_firestore_profile({"id": "p414-inact", "firebase_uid": "fb-p414-inact", "is_active": 0})
                ref6.create.assert_not_called()

                # 7. Missing Firebase UID -> skipped without touching Firestore
                fs7, ref7 = make_fs_mock()
                with patch("app.main._get_firestore_client", return_value=fs7):
                    await _provision_firestore_profile({"id": "p414-nouid", "firebase_uid": ""})
                ref7.create.assert_not_called()

                # 8. Firebase UID mismatch -> 409 without touching Firestore
                fs8, ref8 = make_fs_mock()
                with patch("app.main._get_firestore_client", return_value=fs8):
                    with self.assertRaises(HTTPException) as ctx8:
                        await _provision_firestore_profile({"id": "p414-ok", "firebase_uid": "fb-p414-ok"}, expected_uid="fb-wrong")
                self.assertEqual(ctx8.exception.status_code, 409)
                ref8.create.assert_not_called()

                # 9. Transient failure then success within bounded retries
                fs9, ref9 = make_fs_mock(create_side_effect=[RuntimeError("transient"), None])
                with patch("app.main._get_firestore_client", return_value=fs9):
                    await _provision_firestore_profile({"id": "p414-ok", "firebase_uid": "fb-p414-ok"}, max_attempts=2)
                self.assertEqual(ref9.create.call_count, 2)

                # 10 & 11. Retry exhaustion -> 502 and preserves pending_firestore_provision
                fs10, ref10 = make_fs_mock(create_side_effect=[RuntimeError("err1"), RuntimeError("err2")])
                with patch("app.main._get_firestore_client", return_value=fs10):
                    with self.assertRaises(HTTPException) as ctx10:
                        await _provision_firestore_profile({"id": "p414-fail", "firebase_uid": "fb-p414-fail"}, max_attempts=2)
                self.assertEqual(ctx10.exception.status_code, 502)
                self.assertEqual(ref10.create.call_count, 2)
                row_fail = (await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p414-fail'"))[0]
                fail_state = json.loads(row_fail["auth_sync_status"])
                self.assertEqual(fail_state["status"], "pending_firestore_provision")
                self.assertEqual(fail_state["attempts"], 2)

        asyncio.run(run_all())

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_15_provision_concurrency_and_rules_schema_conflicts(self):
        """Phase 4.15: Extra disallowed fields, concurrent role/active/delete races, repeated conflict retries, and dual provisioning."""
        import asyncio
        import httpx
        from fastapi import HTTPException
        from app.main import ACCOUNT_SYNC_RETRY_STATE, MAX_SYNC_RETRY_ATTEMPTS, _provision_firestore_profile

        class AlreadyExists(Exception):
            pass

        async def run_415():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p415-schema', 'fb-p415-schema', 's415@kgkite.ac.in', 'P415 Schema', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p415-role', 'fb-p415-role', 'r415@kgkite.ac.in', 'P415 Role', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p415-deact', 'fb-p415-deact', 'd415@kgkite.ac.in', 'P415 Deact', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p415-del', 'fb-p415-del', 'del415@kgkite.ac.in', 'P415 Del', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p415-retry', 'fb-p415-retry', 'ret415@kgkite.ac.in', 'P415 Retry', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p415-conc', 'fb-p415-conc', 'c415@kgkite.ac.in', 'P415 Conc', 'student', 1)")

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            with patch("app.main.firebase_admin._apps", {"default": True}), \
                 patch("app.main.firebase_auth.update_user"), \
                 patch("app.main.firebase_auth.revoke_refresh_tokens"):

                # 1. Existing doc with matching identity BUT extra disallowed fields (year_of_study) -> 409 FirestoreSchemaConflict, not synced
                fs1 = MagicMock()
                ref1 = MagicMock()
                snap1 = MagicMock()
                snap1.exists = True
                snap1.to_dict.return_value = {
                    "id": "p415-schema", "firebase_uid": "fb-p415-schema", "role": "student", "is_active": True, "year_of_study": "3rd Year"
                }
                ref1.get.return_value = snap1
                ref1.create.side_effect = AlreadyExists("exists")
                fs1.collection.return_value.document.return_value = ref1
                with patch("app.main._get_firestore_client", return_value=fs1):
                    with self.assertRaises(HTTPException) as ctx1:
                        await _provision_firestore_profile({"id": "p415-schema", "firebase_uid": "fb-p415-schema"})
                self.assertEqual(ctx1.exception.status_code, 409)
                ref1.set.assert_not_called()
                row1 = (await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p415-schema'"))[0]
                self.assertEqual(json.loads(row1["auth_sync_status"])["err"], "FirestoreSchemaConflict")

                # 2. Role change in D1 during create() -> 409 + reconciles
                from app.main import SQLiteD1Client
                shared_conn = SQLiteD1Client().conn
                fs2 = MagicMock()
                ref2 = MagicMock()
                def mutate_role_in_sqlite(payload):
                    shared_conn.execute("UPDATE profiles SET role = 'faculty' WHERE id = 'p415-role'")
                    shared_conn.commit()
                ref2.create.side_effect = mutate_role_in_sqlite
                fs2.collection.return_value.document.return_value = ref2
                with patch("app.main._get_firestore_client", return_value=fs2), \
                     patch("app.main._reconcile_external_to_latest_d1", return_value=True) as mock_rec2:
                    with self.assertRaises(HTTPException) as ctx2:
                        await _provision_firestore_profile({"id": "p415-role", "firebase_uid": "fb-p415-role"})
                self.assertEqual(ctx2.exception.status_code, 409)
                mock_rec2.assert_called_once()

                # 3. Active status change (1 -> 0) during create() -> 409 + reconciles to inactive
                fs3 = MagicMock()
                ref3 = MagicMock()
                def mutate_deact_in_sqlite(payload):
                    shared_conn.execute("UPDATE profiles SET is_active = 0 WHERE id = 'p415-deact'")
                    shared_conn.commit()
                ref3.create.side_effect = mutate_deact_in_sqlite
                fs3.collection.return_value.document.return_value = ref3
                with patch("app.main._get_firestore_client", return_value=fs3), \
                     patch("app.main._reconcile_external_to_latest_d1", return_value=True) as mock_rec3:
                    with self.assertRaises(HTTPException) as ctx3:
                        await _provision_firestore_profile({"id": "p415-deact", "firebase_uid": "fb-p415-deact"})
                self.assertEqual(ctx3.exception.status_code, 409)
                mock_rec3.assert_called_once()

                # 4. Profile deletion during create() -> 409 + fail-closed Firestore disable
                fs4 = MagicMock()
                ref4 = MagicMock()
                created_p415 = {}
                def delete_in_sqlite(payload):
                    from datetime import datetime, timezone
                    from types import SimpleNamespace
                    created_p415.update(payload)
                    shared_conn.execute("DELETE FROM profiles WHERE id = 'p415-del'")
                    shared_conn.commit()
                    return SimpleNamespace(update_time=datetime(2026, 1, 1, tzinfo=timezone.utc))
                def get_p415():
                    from datetime import datetime, timezone
                    s4 = MagicMock()
                    s4.exists = bool(created_p415)
                    s4.to_dict.return_value = dict(created_p415) if created_p415 else None
                    s4.update_time = datetime(2026, 1, 1, tzinfo=timezone.utc) if created_p415 else None
                    return s4
                ref4.create.side_effect = delete_in_sqlite
                ref4.get.side_effect = get_p415
                fs4.collection.return_value.document.return_value = ref4
                with patch("app.main._get_firestore_client", return_value=fs4):
                    with self.assertRaises(HTTPException) as ctx4:
                        await _provision_firestore_profile({"id": "p415-del", "firebase_uid": "fb-p415-del"})
                self.assertEqual(ctx4.exception.status_code, 409)
                ref4.delete.assert_called_once()
                ref4.set.assert_not_called()

                # 5 & 6. Repeated retry after identity conflict hits MAX_SYNC_RETRY_ATTEMPTS (429), and valid pending_firestore_provision recovers (200)
                transport = httpx.ASGITransport(app=app)
                async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                    # Seed conflict on p415-schema and retry until 429
                    with patch("app.main._get_firestore_client", return_value=fs1):
                        for _ in range(MAX_SYNC_RETRY_ATTEMPTS - 1):
                            r_conf = await ac.post("/api/profiles/p415-schema/retry-sync")
                            self.assertEqual(r_conf.status_code, 409)
                        r_cap = await ac.post("/api/profiles/p415-schema/retry-sync")
                        self.assertEqual(r_cap.status_code, 429)
                    ref1.set.assert_not_called()

                    # Pending recovery on p415-retry succeeds cleanly
                    await db_execute(
                        "UPDATE profiles SET auth_sync_status = ? WHERE id = 'p415-retry'",
                        [json.dumps({"op": "provision_firestore", "status": "pending_firestore_provision", "attempts": 1, "in_progress": False}, separators=(",", ":"))],
                    )
                    fs_ok = MagicMock()
                    with patch("app.main._get_firestore_client", return_value=fs_ok):
                        r_ok = await ac.post("/api/profiles/p415-retry/retry-sync")
                    self.assertEqual(r_ok.status_code, 200)
                    row_ret = (await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p415-retry'"))[0]
                    self.assertEqual(row_ret["auth_sync_status"], "synced")

                # 7. Concurrent provisioning attempts for same UID -> one creates, second hits AlreadyExists & converges cleanly
                store = {}
                fs_conc = MagicMock()
                ref_conc = MagicMock()
                def conc_create(payload):
                    if "fb-p415-conc" in store:
                        raise AlreadyExists("exists")
                    store["fb-p415-conc"] = dict(payload)
                def conc_get():
                    s = MagicMock()
                    s.exists = "fb-p415-conc" in store
                    s.to_dict.return_value = store.get("fb-p415-conc")
                    return s
                ref_conc.create.side_effect = conc_create
                ref_conc.get.side_effect = conc_get
                fs_conc.collection.return_value.document.return_value = ref_conc
                with patch("app.main._get_firestore_client", return_value=fs_conc):
                    await asyncio.gather(
                        _provision_firestore_profile({"id": "p415-conc", "firebase_uid": "fb-p415-conc"}),
                        _provision_firestore_profile({"id": "p415-conc", "firebase_uid": "fb-p415-conc"}),
                    )
                ref_conc.set.assert_not_called()
                row_conc = (await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p415-conc'"))[0]
                self.assertEqual(row_conc["auth_sync_status"], "synced")

        asyncio.run(asyncio.wait_for(run_415(), timeout=5.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_16_full_lifecycle_cross_service_failures(self):
        """Phase 4.16: Complete cross-service failure scenarios, role/UID drift during retry, concurrent retries, delayed retry after delete, and repeated reconciliation."""
        import asyncio
        import httpx
        from app.main import ACCOUNT_SYNC_RETRY_STATE, SQLiteD1Client, _reconcile_external_to_latest_d1

        async def run_416():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p416-fb', 'fb-p416-fb', 'fb416@kgkite.ac.in', 'P416 FB', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p416-fs', 'fb-p416-fs', 'fs416@kgkite.ac.in', 'P416 FS', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p416-role', 'fb-p416-role', 'r416@kgkite.ac.in', 'P416 Role', 'student', 0)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p416-uid', 'fb-p416-uid1', 'u416@kgkite.ac.in', 'P416 UID', 'student', 0)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p416-conc', 'fb-p416-conc', 'c416@kgkite.ac.in', 'P416 Conc', 'student', 0)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p416-del', 'fb-p416-del', 'd416@kgkite.ac.in', 'P416 Del', 'student', 1)")

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            fb_disabled = {}
            fs_state = {}

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            def make_fs_client(fail_uid=None):
                fs = MagicMock()
                def doc_fn(doc_id):
                    doc = MagicMock()
                    snap = MagicMock()
                    snap.exists = True
                    snap.to_dict.return_value = {
                        "id": "p416-uid" if doc_id.startswith("fb-p416-uid") else doc_id.removeprefix("fb-"),
                        "firebase_uid": doc_id,
                        "role": "student",
                        "is_active": True,
                    }
                    doc.get.return_value = snap
                    def upd_fn(data):
                        if fail_uid and doc_id == fail_uid:
                            raise RuntimeError("Firestore outage")
                        fs_state[doc_id] = dict(data)
                    doc.update.side_effect = upd_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"):

                    # 1. D1 update succeeds, Firebase Auth update fails -> pending_inactive persisted
                    with patch("app.main.firebase_auth.update_user", side_effect=RuntimeError("FB Auth down")), \
                         patch("app.main._get_firestore_client", return_value=make_fs_client()):
                        r1 = await ac.put("/api/profiles/p416-fb", json={"is_active": False})
                    self.assertEqual(r1.status_code, 502)
                    row1 = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'p416-fb'"))[0]
                    self.assertEqual(row1["is_active"], 0)
                    self.assertEqual(json.loads(row1["auth_sync_status"])["status"], "pending_disabled")

                    # 2 & 3. D1 + Firebase Auth succeed, Firestore fails -> pending_inactive persisted, retry recovers
                    with patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled.__setitem__(uid, disabled)), \
                         patch("app.main._get_firestore_client", return_value=make_fs_client(fail_uid="fb-p416-fs")):
                        r2 = await ac.put("/api/profiles/p416-fs", json={"is_active": False})
                    self.assertEqual(r2.status_code, 502)
                    self.assertTrue(fb_disabled["fb-p416-fs"])
                    row2 = (await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p416-fs'"))[0]
                    self.assertEqual(json.loads(row2["auth_sync_status"])["status"], "pending_disabled")
                    with patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled.__setitem__(uid, disabled)), \
                         patch("app.main._get_firestore_client", return_value=make_fs_client()):
                        r2_ret = await ac.post("/api/profiles/p416-fs/retry-sync")
                    self.assertEqual(r2_ret.status_code, 200)
                    self.assertFalse(fs_state["fb-p416-fs"]["is_active"])

                    # 4. Role changes while retry is running -> Firestore converges to latest D1 role
                    await db_execute(
                        "UPDATE profiles SET auth_sync_status = ? WHERE id = 'p416-role'",
                        [json.dumps({"op": "enable", "status": "pending_active", "intended_active": 1, "attempts": 1, "in_progress": False}, separators=(",", ":"))],
                    )
                    shared_conn = SQLiteD1Client().conn
                    def change_role_during_fb(uid, disabled=False):
                        fb_disabled[uid] = disabled
                        shared_conn.execute("UPDATE profiles SET role = 'faculty' WHERE id = 'p416-role'")
                        shared_conn.commit()
                    with patch("app.main.firebase_auth.update_user", side_effect=change_role_during_fb), \
                         patch("app.main._get_firestore_client", return_value=make_fs_client()):
                        # Re-read happens at start of retry-sync; also test _reconcile_external_to_latest_d1 converges role
                        r_role = await ac.post("/api/profiles/p416-role/retry-sync")
                    self.assertEqual(r_role.status_code, 200)
                    prof_role = (await db_query("SELECT * FROM profiles WHERE id = 'p416-role'"))[0]
                    with patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled.__setitem__(uid, disabled)), \
                         patch("app.main._get_firestore_client", return_value=make_fs_client()):
                        ok_rec = await _reconcile_external_to_latest_d1("p416-role", prof_role, "fb-p416-role")
                    self.assertTrue(ok_rec)
                    self.assertEqual(fs_state["fb-p416-role"]["role"], "faculty")

                    # 5. UID changes before retry runs -> retry uses latest D1 firebase_uid
                    await db_execute(
                        "UPDATE profiles SET firebase_uid = 'fb-p416-uid2', auth_sync_status = ? WHERE id = 'p416-uid'",
                        [json.dumps({"op": "disable", "status": "pending_disabled", "intended_active": 0, "attempts": 1, "in_progress": False}, separators=(",", ":"))],
                    )
                    with patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled.__setitem__(uid, disabled)), \
                         patch("app.main._get_firestore_client", return_value=make_fs_client()):
                        r_uid = await ac.post("/api/profiles/p416-uid/retry-sync")
                    self.assertEqual(r_uid.status_code, 200)
                    self.assertEqual(r_uid.json()["firebase_uid"], "fb-p416-uid2")
                    self.assertTrue(fb_disabled["fb-p416-uid2"])

                    # 6. Two retries execute concurrently (overlapping via barrier) -> one wins (200), one gets 409
                    from app.main import sync_firestore_profile_status as real_sync_fs_416
                    await db_execute(
                        "UPDATE profiles SET auth_sync_status = ? WHERE id = 'p416-conc'",
                        [json.dumps({"op": "disable", "status": "pending_disabled", "intended_active": 0, "attempts": 1, "in_progress": False}, separators=(",", ":"))],
                    )
                    conc_paused = asyncio.Event()
                    conc_resume = asyncio.Event()
                    async def paused_sync_fs(target_profile, is_active):
                        if target_profile.get("id") == "p416-conc" and not conc_paused.is_set():
                            conc_paused.set()
                            await conc_resume.wait()
                        return await real_sync_fs_416(target_profile, is_active)

                    with patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled.__setitem__(uid, disabled)), \
                         patch("app.main._get_firestore_client", return_value=make_fs_client()), \
                         patch("app.main.sync_firestore_profile_status", side_effect=paused_sync_fs):
                        t_a = asyncio.create_task(ac.post("/api/profiles/p416-conc/retry-sync"))
                        await conc_paused.wait()
                        res_b = await ac.post("/api/profiles/p416-conc/retry-sync")
                        conc_resume.set()
                        res_a = await t_a
                    self.assertEqual(sorted([res_a.status_code, res_b.status_code]), [200, 409])

                    # 7. Delayed retry after profile deletion -> 404, never recreates profile
                    with patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled.__setitem__(uid, disabled)), \
                         patch("app.main._get_firestore_client", return_value=make_fs_client()):
                        r_del = await ac.delete("/api/profiles/p416-del")
                        self.assertEqual(r_del.status_code, 200)
                        r_del_retry = await ac.post("/api/profiles/p416-del/retry-sync")
                        self.assertEqual(r_del_retry.status_code, 404)

        asyncio.run(asyncio.wait_for(run_416(), timeout=5.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_17_role_sync_identity_and_schema_safety(self):
        """Phase 4.17: sync_firestore_profile_status validates identity/schema before updating and never falls back to legacy docs."""
        import asyncio
        import httpx
        from app.main import ACCOUNT_SYNC_RETRY_STATE, FirestoreDocumentNotFoundError, FirestoreProfileConflictError, _reconcile_external_to_latest_d1, sync_firestore_profile_status

        async def run_417():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p417-ok', 'fb-p417-ok', 'ok417@kgkite.ac.in', 'P417 Ok', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p417-uid', 'fb-p417-uid', 'u417@kgkite.ac.in', 'P417 UID', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p417-id', 'fb-p417-id', 'i417@kgkite.ac.in', 'P417 ID', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p417-ext', 'fb-p417-ext', 'e417@kgkite.ac.in', 'P417 Ext', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p417-miss', 'fb-p417-miss', 'm417@kgkite.ac.in', 'P417 Miss', 'student', 1)")

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            docs_store = {
                "fb-p417-ok": {"id": "p417-ok", "firebase_uid": "fb-p417-ok", "role": "student", "is_active": True},
                "fb-p417-uid": {"id": "p417-uid", "firebase_uid": "fb-OTHER", "role": "student", "is_active": True},
                "fb-p417-id": {"id": "other-d1-id", "firebase_uid": "fb-p417-id", "role": "student", "is_active": True},
                "fb-p417-ext": {"id": "p417-ext", "firebase_uid": "fb-p417-ext", "role": "student", "is_active": True, "year_of_study": "3rd Year"},
                # Legacy doc keyed by D1 id only (no canonical fb-p417-miss)
                "p417-miss": {"id": "p417-miss", "firebase_uid": "fb-p417-miss", "role": "student", "is_active": True},
            }
            update_calls = []

            def make_fs():
                fs = MagicMock()
                def doc_fn(doc_id):
                    doc = MagicMock()
                    snap = MagicMock()
                    snap.exists = doc_id in docs_store
                    snap.to_dict.return_value = dict(docs_store[doc_id]) if doc_id in docs_store else None
                    doc.get.return_value = snap
                    def upd_fn(data):
                        update_calls.append((doc_id, dict(data)))
                        docs_store[doc_id].update(data)
                    doc.update.side_effect = upd_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user"), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs):

                    # 1 & 9. Correct canonical document: role change, deactivation, and reactivation succeed
                    r_role = await ac.put("/api/profiles/p417-ok", json={"role": "faculty"})
                    self.assertEqual(r_role.status_code, 200)
                    self.assertEqual(docs_store["fb-p417-ok"]["role"], "faculty")
                    r_deact = await ac.put("/api/profiles/p417-ok", json={"is_active": False})
                    self.assertEqual(r_deact.status_code, 200)
                    self.assertFalse(docs_store["fb-p417-ok"]["is_active"])
                    r_react = await ac.put("/api/profiles/p417-ok", json={"is_active": True})
                    self.assertEqual(r_react.status_code, 200)
                    self.assertTrue(docs_store["fb-p417-ok"]["is_active"])

                    # 2. Wrong firebase_uid -> 409, no update() call, doc unchanged
                    before_calls = len(update_calls)
                    r_uid = await ac.put("/api/profiles/p417-uid", json={"role": "faculty"})
                    self.assertEqual(r_uid.status_code, 409)
                    self.assertEqual(len(update_calls), before_calls)
                    self.assertEqual(docs_store["fb-p417-uid"]["role"], "student")

                    # 3. Wrong id -> 409, no update() call, doc unchanged
                    r_id = await ac.put("/api/profiles/p417-id", json={"role": "faculty"})
                    self.assertEqual(r_id.status_code, 409)
                    self.assertEqual(len(update_calls), before_calls)
                    self.assertEqual(docs_store["fb-p417-id"]["role"], "student")

                    # 4. Extra disallowed field (year_of_study) -> 409, no update() call, doc unchanged
                    r_ext = await ac.put("/api/profiles/p417-ext", json={"role": "faculty"})
                    self.assertEqual(r_ext.status_code, 409)
                    self.assertEqual(len(update_calls), before_calls)
                    self.assertEqual(docs_store["fb-p417-ext"]["role"], "student")

                    # 5. Missing canonical document -> no legacy profiles/{d1_id} fallback
                    with self.assertRaises(FirestoreDocumentNotFoundError):
                        await sync_firestore_profile_status(
                            {"id": "p417-miss", "firebase_uid": "fb-p417-miss", "role": "student"},
                            is_active=True,
                        )
                    self.assertEqual(docs_store["p417-miss"]["role"], "student")

                    # 6. Conflict during retry -> 409, remains recoverable (not synced), no update() call
                    await db_execute(
                        "UPDATE profiles SET is_active = 0, auth_sync_status = ? WHERE id = 'p417-ext'",
                        [json.dumps({"op": "disable", "status": "pending_disabled", "intended_active": 0, "attempts": 1, "in_progress": False}, separators=(",", ":"))],
                    )
                    r_ret_conf = await ac.post("/api/profiles/p417-ext/retry-sync")
                    self.assertEqual(r_ret_conf.status_code, 409)
                    self.assertEqual(len(update_calls), before_calls)
                    row_ext = (await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p417-ext'"))[0]
                    st_ext = json.loads(row_ext["auth_sync_status"])
                    self.assertEqual(st_ext["status"], "pending_disabled")
                    self.assertEqual(st_ext["err"], "FirestoreSchemaConflict")

                    # 7 & 8. D1 role changes before reconciliation -> reconciliation uses latest D1 role and is idempotent
                    await db_execute("UPDATE profiles SET role = 'admin' WHERE id = 'p417-ok'")
                    stale_arg = {"id": "p417-ok", "firebase_uid": "fb-p417-ok", "role": "student"}
                    self.assertTrue(await _reconcile_external_to_latest_d1("p417-ok", stale_arg, "fb-p417-ok"))
                    self.assertEqual(docs_store["fb-p417-ok"]["role"], "admin")
                    self.assertTrue(await _reconcile_external_to_latest_d1("p417-ok", stale_arg, "fb-p417-ok"))
                    self.assertEqual(docs_store["fb-p417-ok"]["role"], "admin")

        asyncio.run(asyncio.wait_for(run_417(), timeout=5.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_18_missing_uid_and_invalid_firestore_doc_gaps(self):
        """Phase 4.18: Close missing-UID and invalid-document gaps in sync_firestore_profile_status and all callers."""
        import asyncio
        import httpx
        from fastapi import HTTPException
        from app.main import (
            ACCOUNT_SYNC_RETRY_STATE,
            FirestoreProfileConflictError,
            _reconcile_external_to_latest_d1,
            sync_firebase_account_status,
            sync_firestore_profile_status,
        )

        async def run_418():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p418-missing', NULL, 'm418@kgkite.ac.in', 'P418 Missing', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p418-space', '   ', 's418@kgkite.ac.in', 'P418 Space', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p418-none', 'fb-p418-none', 'n418@kgkite.ac.in', 'P418 None', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p418-list', 'fb-p418-list', 'l418@kgkite.ac.in', 'P418 List', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p418-str', 'fb-p418-str', 'str418@kgkite.ac.in', 'P418 Str', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p418-ok', 'fb-p418-ok', 'ok418@kgkite.ac.in', 'P418 Ok', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p418-uidconf', 'fb-p418-uidconf', 'uc418@kgkite.ac.in', 'P418 UIDConf', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p418-disallowed', 'fb-p418-disallowed', 'd418@kgkite.ac.in', 'P418 Disallowed', 'student', 1, 'synced')")

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            docs_store = {
                # Legacy doc keyed by D1 id that must NEVER be touched
                "p418-missing": {"id": "p418-missing", "firebase_uid": "p418-missing", "role": "student", "is_active": True},
                "p418-space": {"id": "p418-space", "firebase_uid": "p418-space", "role": "student", "is_active": True},
                # Invalid to_dict() payloads
                "fb-p418-none": None,
                "fb-p418-list": ["not", "a", "dict"],
                "fb-p418-str": "not-a-dict",
                # Valid canonical document
                "fb-p418-ok": {"id": "p418-ok", "firebase_uid": "fb-p418-ok", "role": "student", "is_active": True},
                # Existing conflict cases
                "fb-p418-uidconf": {"id": "p418-uidconf", "firebase_uid": "fb-OTHER", "role": "student", "is_active": True},
                "fb-p418-disallowed": {"id": "p418-disallowed", "firebase_uid": "fb-p418-disallowed", "role": "student", "is_active": True, "year_of_study": "2nd Year"},
            }
            accessed_doc_ids = []
            update_calls = []

            def make_fs():
                fs = MagicMock()
                def doc_fn(doc_id):
                    accessed_doc_ids.append(doc_id)
                    doc = MagicMock()
                    snap = MagicMock()
                    snap.exists = doc_id in docs_store
                    val = docs_store.get(doc_id)
                    snap.to_dict.return_value = dict(val) if isinstance(val, dict) else val
                    doc.get.return_value = snap
                    def upd_fn(data):
                        update_calls.append((doc_id, dict(data)))
                        docs_store[doc_id].update(data)
                    doc.update.side_effect = upd_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                u.email = f"{uid}@kgkite.ac.in"
                return u

            def make_fb_user_by_email(email):
                u = MagicMock()
                u.uid = "fb-resolved-by-email"
                u.email = email
                return u

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.get_user_by_email", side_effect=make_fb_user_by_email), \
                     patch("app.main.firebase_auth.update_user"), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs):

                    # 1. Missing D1 firebase_uid: no Firestore lookup or update occurs
                    accessed_doc_ids.clear()
                    update_calls.clear()
                    with self.assertRaises(FirestoreProfileConflictError) as ctx1:
                        await sync_firestore_profile_status({"id": "p418-missing", "firebase_uid": None, "role": "student"}, is_active=False)
                    self.assertEqual(ctx1.exception.category, "FirestoreIdentityConflict")
                    self.assertEqual(accessed_doc_ids, [])
                    self.assertEqual(update_calls, [])

                    # 2. Empty or whitespace-only UID: no Firestore lookup or update occurs
                    for bad_uid in ("", "   ", "\t\n"):
                        accessed_doc_ids.clear()
                        update_calls.clear()
                        with self.assertRaises(FirestoreProfileConflictError) as ctx2:
                            await sync_firestore_profile_status({"id": "p418-space", "firebase_uid": bad_uid, "role": "student"}, is_active=True)
                        self.assertEqual(ctx2.exception.category, "FirestoreIdentityConflict")
                        self.assertEqual(accessed_doc_ids, [])
                        self.assertEqual(update_calls, [])

                    # 3. Existing snapshot with to_dict() == None: schema conflict, no update
                    accessed_doc_ids.clear()
                    update_calls.clear()
                    with self.assertRaises(FirestoreProfileConflictError) as ctx3:
                        await sync_firestore_profile_status({"id": "p418-none", "firebase_uid": "fb-p418-none", "role": "student"}, is_active=False)
                    self.assertEqual(ctx3.exception.category, "FirestoreSchemaConflict")
                    self.assertEqual(accessed_doc_ids, ["fb-p418-none"])
                    self.assertEqual(update_calls, [])

                    # 4. Existing snapshot with list or str from to_dict(): schema conflict, no update
                    for pid, fuid in (("p418-list", "fb-p418-list"), ("p418-str", "fb-p418-str")):
                        accessed_doc_ids.clear()
                        update_calls.clear()
                        with self.assertRaises(FirestoreProfileConflictError) as ctx4:
                            await sync_firestore_profile_status({"id": pid, "firebase_uid": fuid, "role": "student"}, is_active=True)
                        self.assertEqual(ctx4.exception.category, "FirestoreSchemaConflict")
                        self.assertEqual(accessed_doc_ids, [fuid])
                        self.assertEqual(update_calls, [])

                    # 5. Valid UID and valid dictionary: normal role/active sync still works
                    accessed_doc_ids.clear()
                    update_calls.clear()
                    r_ok = await ac.put("/api/profiles/p418-ok", json={"role": "faculty"})
                    self.assertEqual(r_ok.status_code, 200)
                    self.assertEqual(accessed_doc_ids, ["fb-p418-ok"])
                    self.assertEqual(len(update_calls), 1)
                    self.assertEqual(update_calls[0][0], "fb-p418-ok")
                    self.assertEqual(update_calls[0][1]["role"], "faculty")
                    self.assertTrue(update_calls[0][1]["is_active"])

                    accessed_doc_ids.clear()
                    update_calls.clear()
                    r_ok_deact = await ac.put("/api/profiles/p418-ok", json={"is_active": False})
                    self.assertEqual(r_ok_deact.status_code, 200)
                    self.assertEqual(accessed_doc_ids, ["fb-p418-ok"])
                    self.assertEqual(len(update_calls), 1)
                    self.assertEqual(update_calls[0][0], "fb-p418-ok")
                    self.assertFalse(update_calls[0][1]["is_active"])

                    # 6. Existing identity and disallowed-field conflicts remain unchanged and do not trigger updates
                    accessed_doc_ids.clear()
                    update_calls.clear()
                    r_uidconf = await ac.put("/api/profiles/p418-uidconf", json={"role": "faculty"})
                    self.assertEqual(r_uidconf.status_code, 409)
                    self.assertTrue(all(d == "fb-p418-uidconf" for d in accessed_doc_ids))
                    self.assertEqual(update_calls, [])

                    accessed_doc_ids.clear()
                    update_calls.clear()
                    r_dis = await ac.put("/api/profiles/p418-disallowed", json={"role": "faculty"})
                    self.assertEqual(r_dis.status_code, 409)
                    self.assertTrue(all(d == "fb-p418-disallowed" for d in accessed_doc_ids))
                    self.assertEqual(update_calls, [])

                    # 7. Callers, retry, and reconciliation preserve pending state rather than marking synced
                    # 7a. update_profile role change with whitespace-only UID -> 409, pending_reconcile, zero FS lookups/updates
                    accessed_doc_ids.clear()
                    update_calls.clear()
                    r_space_role = await ac.put("/api/profiles/p418-space", json={"role": "faculty"})
                    self.assertEqual(r_space_role.status_code, 409)
                    self.assertEqual(accessed_doc_ids, [])
                    self.assertEqual(update_calls, [])
                    st_space = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p418-space'"))[0]["auth_sync_status"])
                    self.assertEqual(st_space["status"], "pending_reconcile")
                    self.assertEqual(st_space["err"], "FirestoreIdentityConflict")

                    # 7b. sync_firebase_account_status with missing UID -> 409, pending_disabled, zero FS lookups/updates
                    accessed_doc_ids.clear()
                    update_calls.clear()
                    prof_missing = (await db_query("SELECT * FROM profiles WHERE id = 'p418-missing'"))[0]
                    with self.assertRaises(HTTPException) as http_ctx:
                        await sync_firebase_account_status(prof_missing, disabled=True)
                    self.assertEqual(http_ctx.exception.status_code, 409)
                    self.assertEqual(accessed_doc_ids, [])
                    self.assertEqual(update_calls, [])
                    st_miss = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p418-missing'"))[0]["auth_sync_status"])
                    self.assertEqual(st_miss["status"], "pending_disabled")
                    self.assertEqual(st_miss["err"], "FirestoreIdentityConflict")

                    # 7c. retry-sync on p418-missing -> 409, remains pending_disabled, zero FS lookups/updates
                    accessed_doc_ids.clear()
                    update_calls.clear()
                    r_retry_miss = await ac.post("/api/profiles/p418-missing/retry-sync")
                    self.assertEqual(r_retry_miss.status_code, 409)
                    self.assertEqual(accessed_doc_ids, [])
                    self.assertEqual(update_calls, [])
                    st_miss_retry = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p418-missing'"))[0]["auth_sync_status"])
                    self.assertEqual(st_miss_retry["status"], "pending_active")
                    self.assertEqual(st_miss_retry["err"], "FirestoreIdentityConflict")

                    # 7d. retry-sync & reconciliation on p418-none (to_dict() == None) -> 409/False, pending state preserved, zero updates
                    await db_execute(
                        "UPDATE profiles SET is_active = 0, auth_sync_status = ? WHERE id = 'p418-none'",
                        [json.dumps({"op": "disable", "status": "pending_disabled", "intended_active": 0, "attempts": 1, "in_progress": False}, separators=(",", ":"))],
                    )
                    accessed_doc_ids.clear()
                    update_calls.clear()
                    r_retry_none = await ac.post("/api/profiles/p418-none/retry-sync")
                    self.assertEqual(r_retry_none.status_code, 409)
                    self.assertEqual(accessed_doc_ids, ["fb-p418-none"])
                    self.assertEqual(update_calls, [])
                    st_none = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p418-none'"))[0]["auth_sync_status"])
                    self.assertEqual(st_none["status"], "pending_disabled")
                    self.assertEqual(st_none["err"], "FirestoreSchemaConflict")

                    accessed_doc_ids.clear()
                    update_calls.clear()
                    prof_list = (await db_query("SELECT * FROM profiles WHERE id = 'p418-list'"))[0]
                    rec_ok = await _reconcile_external_to_latest_d1("p418-list", prof_list, "fb-p418-list")
                    self.assertFalse(rec_ok)
                    self.assertEqual(accessed_doc_ids, ["fb-p418-list"])
                    self.assertEqual(update_calls, [])
                    st_list = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p418-list'"))[0]["auth_sync_status"])
                    self.assertEqual(st_list["status"], "pending_reconcile")
                    self.assertEqual(st_list["err"], "FirestoreSchemaConflict")

        asyncio.run(asyncio.wait_for(run_418(), timeout=10.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_20_firestore_unavailable_fail_closed_and_validation_order(self):
        """Phase 4.20: sync_firestore_profile_status never returns [] on unavailable Firebase and validates UID before client access."""
        import asyncio
        import httpx
        from fastapi import HTTPException
        from app.main import (
            ACCOUNT_SYNC_RETRY_STATE,
            FirestoreProfileConflictError,
            _reconcile_external_to_latest_d1,
            sync_firebase_account_status,
            sync_firestore_profile_status,
        )

        async def run_420():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p420-valid', 'fb-p420-valid', 'v420@kgkite.ac.in', 'P420 Valid', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p420-role', 'fb-p420-role', 'r420@kgkite.ac.in', 'P420 Role', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p420-del', 'fb-p420-del', 'd420@kgkite.ac.in', 'P420 Del', 'student', 1, 'synced')")

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            docs_store = {
                "fb-p420-valid": {"id": "p420-valid", "firebase_uid": "fb-p420-valid", "role": "student", "is_active": True},
                "fb-p420-role": {"id": "p420-role", "firebase_uid": "fb-p420-role", "role": "student", "is_active": True},
                "fb-p420-del": {"id": "p420-del", "firebase_uid": "fb-p420-del", "role": "student", "is_active": True},
            }
            update_calls = []

            def make_fs():
                fs = MagicMock()
                def doc_fn(doc_id):
                    doc = MagicMock()
                    snap = MagicMock()
                    snap.exists = doc_id in docs_store
                    val = docs_store.get(doc_id)
                    snap.to_dict.return_value = dict(val) if isinstance(val, dict) else val
                    doc.get.return_value = snap
                    def upd_fn(data):
                        update_calls.append((doc_id, dict(data)))
                        docs_store[doc_id].update(data)
                    doc.update.side_effect = upd_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                u.email = f"{uid}@kgkite.ac.in"
                return u

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                # 1 & 2. Missing / blank / invalid UID with Firebase unavailable -> FirestoreIdentityConflict, zero client calls
                with patch("app.main.firebase_admin._apps", {}), \
                     patch("app.main.ensure_firebase_initialized", return_value=False), \
                     patch("app.main._get_firestore_client", side_effect=make_fs) as mock_get_fs:
                    for bad_profile in (
                        None,
                        {"id": "p420-x", "firebase_uid": None, "role": "student"},
                        {"id": "p420-x", "firebase_uid": "", "role": "student"},
                        {"id": "p420-x", "firebase_uid": "   ", "role": "student"},
                        {"id": "p420-x", "firebase_uid": "a/b", "role": "student"},
                        {"id": "p420-x", "firebase_uid": ".", "role": "student"},
                        {"id": "p420-x", "firebase_uid": "..", "role": "student"},
                    ):
                        with self.assertRaises(FirestoreProfileConflictError) as ctx_bad:
                            await sync_firestore_profile_status(bad_profile, is_active=False)
                        self.assertEqual(ctx_bad.exception.category, "FirestoreIdentityConflict")
                    mock_get_fs.assert_not_called()

                    # 3. Valid UID with Firebase unavailable -> RuntimeError, zero updates
                    with self.assertRaises(RuntimeError):
                        await sync_firestore_profile_status(
                            {"id": "p420-valid", "firebase_uid": "fb-p420-valid", "role": "student"},
                            is_active=False,
                        )
                    mock_get_fs.assert_not_called()
                    self.assertEqual(update_calls, [])

                # 3b. Valid UID when _get_firestore_client() returns None -> RuntimeError, zero updates
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main._get_firestore_client", return_value=None) as mock_none_fs:
                    with self.assertRaises(RuntimeError):
                        await sync_firestore_profile_status(
                            {"id": "p420-valid", "firebase_uid": "fb-p420-valid", "role": "student"},
                            is_active=False,
                        )
                    mock_none_fs.assert_called_once()
                    self.assertEqual(update_calls, [])

                # 4. Valid UID with Firebase initialized (real-like App with .name) -> normal sync works
                fake_app = MagicMock()
                fake_app.name = "[DEFAULT]"
                update_calls.clear()
                with patch("app.main.firebase_admin._apps", {"[DEFAULT]": fake_app}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main._get_firestore_client", side_effect=make_fs):
                    synced_ids = await sync_firestore_profile_status(
                        {"id": "p420-valid", "firebase_uid": "fb-p420-valid", "role": "faculty"},
                        is_active=True,
                    )
                    self.assertEqual(synced_ids, ["fb-p420-valid"])
                    self.assertEqual(len(update_calls), 1)
                    self.assertEqual(docs_store["fb-p420-valid"]["role"], "faculty")

                # 5. Valid UID with mocked Firestore client (patched _apps={"default": True}) -> normal sync works
                update_calls.clear()
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main._get_firestore_client", side_effect=make_fs):
                    synced_ids2 = await sync_firestore_profile_status(
                        {"id": "p420-valid", "firebase_uid": "fb-p420-valid", "role": "student"},
                        is_active=False,
                    )
                    self.assertEqual(synced_ids2, ["fb-p420-valid"])
                    self.assertEqual(len(update_calls), 1)
                    self.assertFalse(docs_store["fb-p420-valid"]["is_active"])

                # 6 & 7. Unavailable-client failure across callers: never reports success or marks synced; retry recovers
                # 7a. sync_firebase_account_status with _get_firestore_client() -> None
                prof_valid = (await db_query("SELECT * FROM profiles WHERE id = 'p420-valid'"))[0]
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user"), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", return_value=None):
                    with self.assertRaises(HTTPException) as http_exc:
                        await sync_firebase_account_status(prof_valid, disabled=True)
                    self.assertEqual(http_exc.exception.status_code, 502)
                st_valid = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p420-valid'"))[0]["auth_sync_status"])
                self.assertEqual(st_valid["status"], "pending_disabled")
                self.assertFalse(st_valid["fs"])

                # 6. Retry after Firebase/Firestore becomes available -> recovers to synced
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user"), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs):
                    r_ret = await ac.post("/api/profiles/p420-valid/retry-sync")
                    self.assertEqual(r_ret.status_code, 200)
                row_valid_after = (await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p420-valid'"))[0]
                self.assertEqual(row_valid_after["auth_sync_status"], "synced")

                # 7b. update_profile role change when Firebase unavailable -> 502, pending_reconcile (not synced)
                with patch("app.main.firebase_admin._apps", {}), \
                     patch("app.main.ensure_firebase_initialized", return_value=False), \
                     patch("app.main._get_firestore_client", side_effect=make_fs) as mock_role_fs:
                    r_role_fail = await ac.put("/api/profiles/p420-role", json={"role": "faculty"})
                    self.assertEqual(r_role_fail.status_code, 502)
                    mock_role_fs.assert_not_called()
                st_role = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p420-role'"))[0]["auth_sync_status"])
                self.assertEqual(st_role["status"], "pending_reconcile")

                # 7c. delete_profile when Firebase unavailable -> 503, pending_disabled (not deleted, not synced)
                with patch("app.main.firebase_admin._apps", {}), \
                     patch("app.main.ensure_firebase_initialized", return_value=False), \
                     patch("app.main._get_firestore_client", side_effect=make_fs) as mock_del_fs:
                    r_del_fail = await ac.delete("/api/profiles/p420-del")
                    self.assertEqual(r_del_fail.status_code, 503)
                    mock_del_fs.assert_not_called()
                row_del = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'p420-del'"))[0]
                self.assertEqual(row_del["is_active"], 0)
                self.assertEqual(json.loads(row_del["auth_sync_status"])["status"], "pending_disabled")

                # 7d. _reconcile_external_to_latest_d1 when Firestore client is None -> returns False, pending_reconcile
                prof_role = (await db_query("SELECT * FROM profiles WHERE id = 'p420-role'"))[0]
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.update_user"), \
                     patch("app.main._get_firestore_client", return_value=None):
                    self.assertFalse(await _reconcile_external_to_latest_d1("p420-role", prof_role, "fb-p420-role"))

        asyncio.run(asyncio.wait_for(run_420(), timeout=10.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_22_email_synchronization_and_cas_retry(self):
        """Phase 4.22: PUT /api/profiles/{id} email sync never uses D1 ID as UID, fails closed, and supports CAS retry."""
        import asyncio
        import httpx
        from app.main import ACCOUNT_SYNC_RETRY_STATE, SQLiteD1Client

        async def run_422_email():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p422-ok', 'fb-p422-ok', 'ok422@kgkite.ac.in', 'P422 Ok', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p422-miss', NULL, 'miss422@kgkite.ac.in', 'P422 Miss', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p422-blank', '   ', 'blank422@kgkite.ac.in', 'P422 Blank', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p422-slash', 'bad/uid', 'slash422@kgkite.ac.in', 'P422 Slash', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p422-conc', 'fb-p422-conc', 'conc422@kgkite.ac.in', 'P422 Conc', 'student', 1, 'synced')")

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            docs_store = {
                "fb-p422-ok": {"id": "p422-ok", "firebase_uid": "fb-p422-ok", "email": "ok422@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p422-conc": {"id": "p422-conc", "firebase_uid": "fb-p422-conc", "email": "conc422@kgkite.ac.in", "role": "student", "is_active": True},
            }
            fb_update_calls = []
            fs_update_calls = []

            def make_fs(fail_doc=None):
                fs = MagicMock()
                def doc_fn(doc_id):
                    doc = MagicMock()
                    snap = MagicMock()
                    snap.exists = doc_id in docs_store
                    snap.to_dict.return_value = dict(docs_store[doc_id]) if doc_id in docs_store else None
                    doc.get.return_value = snap
                    def upd_fn(data):
                        if fail_doc and doc_id == fail_doc:
                            raise RuntimeError("Firestore outage")
                        fs_update_calls.append((doc_id, dict(data)))
                        docs_store[doc_id].update(data)
                    doc.update.side_effect = upd_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            def rec_fb_update(uid, **kwargs):
                fb_update_calls.append((uid, kwargs))

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                # 1. Valid Firebase UID -> updates D1, Firebase Auth, and Firestore; marks synced
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                     patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                    r1 = await ac.put("/api/profiles/p422-ok", json={"email": "ok422.new@kgkite.ac.in"})
                    self.assertEqual(r1.status_code, 200)
                self.assertEqual(fb_update_calls[-1][0], "fb-p422-ok")
                self.assertEqual(fb_update_calls[-1][1]["email"], "ok422.new@kgkite.ac.in")
                self.assertEqual(fs_update_calls[-1][0], "fb-p422-ok")
                self.assertEqual(fs_update_calls[-1][1]["email"], "ok422.new@kgkite.ac.in")
                row1 = (await db_query("SELECT email, auth_sync_status FROM profiles WHERE id = 'p422-ok'"))[0]
                self.assertEqual(row1["email"], "ok422.new@kgkite.ac.in")
                self.assertEqual(row1["auth_sync_status"], "synced")

                # 2 & 3. Missing, blank, or invalid UID -> 409, zero Firebase Auth or Firestore calls, D1 unchanged
                fb_update_calls.clear()
                fs_update_calls.clear()
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                     patch("app.main._get_firestore_client", side_effect=lambda: make_fs()) as mock_fs_bad:
                    for pid, new_em in (
                        ("p422-miss", "miss.new@kgkite.ac.in"),
                        ("p422-blank", "blank.new@kgkite.ac.in"),
                        ("p422-slash", "slash.new@kgkite.ac.in"),
                    ):
                        r_bad = await ac.put(f"/api/profiles/{pid}", json={"email": new_em})
                        self.assertEqual(r_bad.status_code, 409)
                    self.assertEqual(fb_update_calls, [])
                    self.assertEqual(fs_update_calls, [])
                    mock_fs_bad.assert_not_called()

                # 4. Firebase Auth unavailable -> 503, pending_email_sync persisted
                with patch("app.main.firebase_admin._apps", {}), \
                     patch("app.main.ensure_firebase_initialized", return_value=False), \
                     patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update):
                    r_unavail = await ac.put("/api/profiles/p422-ok", json={"email": "ok422.unavail@kgkite.ac.in"})
                    self.assertEqual(r_unavail.status_code, 503)
                self.assertEqual(fb_update_calls, [])
                st_unavail = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p422-ok'"))[0]["auth_sync_status"])
                self.assertEqual(st_unavail["status"], "pending_email_sync")
                self.assertEqual(st_unavail["err"], "FirebaseUnavailable")

                # 5. Firebase Auth update_user failure -> 502, pending_email_sync persisted, zero Firestore updates
                fs_update_calls.clear()
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.update_user", side_effect=RuntimeError("FB outage")), \
                     patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                    r_fb_err = await ac.put("/api/profiles/p422-ok", json={"email": "ok422.fberr@kgkite.ac.in"})
                    self.assertEqual(r_fb_err.status_code, 502)
                self.assertEqual(fs_update_calls, [])
                st_fberr = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p422-ok'"))[0]["auth_sync_status"])
                self.assertEqual(st_fberr["status"], "pending_email_sync")
                self.assertFalse(st_fberr["fb"])
                self.assertFalse(st_fberr["fs"])

                # 6. Firestore email sync failure -> 502, pending_email_sync (fb=True, fs=False)
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                     patch("app.main._get_firestore_client", side_effect=lambda: make_fs(fail_doc="fb-p422-ok")):
                    r_fs_err = await ac.put("/api/profiles/p422-ok", json={"email": "ok422.fserr@kgkite.ac.in"})
                    self.assertEqual(r_fs_err.status_code, 502)
                st_fserr = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p422-ok'"))[0]["auth_sync_status"])
                self.assertEqual(st_fserr["status"], "pending_email_sync")
                self.assertTrue(st_fserr["fb"])
                self.assertFalse(st_fserr["fs"])

                # 7. Retry after temporary failure -> 200, recovers to synced and updates Firestore email
                fs_update_calls.clear()
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                     patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                    r_ret = await ac.post("/api/profiles/p422-ok/retry-sync")
                    self.assertEqual(r_ret.status_code, 200)
                self.assertEqual(docs_store["fb-p422-ok"]["email"], "ok422.fserr@kgkite.ac.in")
                row_ret = (await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p422-ok'"))[0]
                self.assertEqual(row_ret["auth_sync_status"], "synced")

                # 8. Concurrent profile update during email sync -> CAS detects superseded op_id and returns 409
                shared_conn = SQLiteD1Client().conn
                def overwrite_op_during_fb(uid, **kwargs):
                    fb_update_calls.append((uid, kwargs))
                    shared_conn.execute(
                        "UPDATE profiles SET auth_sync_status = ? WHERE id = 'p422-conc'",
                        [json.dumps({"op": "disable", "op_id": "newer-op", "status": "in_progress", "in_progress": True}, separators=(",", ":"))],
                    )
                    shared_conn.commit()
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.update_user", side_effect=overwrite_op_during_fb), \
                     patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                    r_conc = await ac.put("/api/profiles/p422-conc", json={"email": "conc422.new@kgkite.ac.in"})
                    self.assertEqual(r_conc.status_code, 409)
                row_conc = (await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p422-conc'"))[0]
                self.assertNotEqual(row_conc["auth_sync_status"], "synced")

        asyncio.run(asyncio.wait_for(run_422_email(), timeout=10.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_22_uid_binding_fail_closed_and_concurrency(self):
        """Phase 4.22: _verify_token_identity fails closed on D1 UID-binding failure or concurrent UID race."""
        import asyncio
        from app.main import db_execute as real_db_execute, db_query as real_db_query

        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p422-bind-ok', '', 'bindok@kgkite.ac.in', 'Bind Ok', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p422-bind-err', '', 'binderr@kgkite.ac.in', 'Bind Err', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p422-bind-race', '', 'bindrace@kgkite.ac.in', 'Bind Race', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('p422-bind-same', '', 'bindsame@kgkite.ac.in', 'Bind Same', 'student', 1)")

        asyncio.run(seed())
        app.dependency_overrides.clear()

        def token_payload(uid, email):
            return {"uid": uid, "email": email, "email_verified": True, "name": "Test User"}

        # 1. Successful first-login UID binding
        with patch("app.main.ensure_firebase_initialized", return_value=True), \
             patch("app.main.firebase_auth.verify_id_token", return_value=token_payload("fb-bind-ok", "bindok@kgkite.ac.in")):
            r1 = self.client.get("/api/auth/me", headers={"Authorization": "Bearer h.p.s"})
            self.assertEqual(r1.status_code, 200)
            self.assertEqual(r1.json()["firebase_uid"], "fb-bind-ok")

        # 2. D1 write failure during UID binding -> 503 without DB details
        async def fail_bind_write(sql, params=None):
            if "UPDATE profiles SET firebase_uid" in sql:
                raise RuntimeError("D1_SECRET_TABLE_LOCK_ERROR")
            return await real_db_execute(sql, params)

        with patch("app.main.ensure_firebase_initialized", return_value=True), \
             patch("app.main.firebase_auth.verify_id_token", return_value=token_payload("fb-bind-err", "binderr@kgkite.ac.in")), \
             patch("app.main.db_execute", side_effect=fail_bind_write):
            r2 = self.client.get("/api/auth/me", headers={"Authorization": "Bearer h.p.s"})
            self.assertEqual(r2.status_code, 503)
            self.assertNotIn("D1_SECRET_TABLE_LOCK_ERROR", r2.text)

        # 3. Subsequent valid login after transient D1 failure recovers cleanly
        with patch("app.main.ensure_firebase_initialized", return_value=True), \
             patch("app.main.firebase_auth.verify_id_token", return_value=token_payload("fb-bind-err", "binderr@kgkite.ac.in")):
            r3 = self.client.get("/api/auth/me", headers={"Authorization": "Bearer h.p.s"})
            self.assertEqual(r3.status_code, 200)
            self.assertEqual(r3.json()["firebase_uid"], "fb-bind-err")

        # 4. D1 write succeeds but verification read fails -> 503
        call_count = {"q": 0}
        async def fail_verify_read(sql, params=None):
            if "FROM profiles WHERE id = ?" in sql and "LIMIT 1" in sql:
                call_count["q"] += 1
                if call_count["q"] == 1:
                    raise RuntimeError("D1 read timeout")
            return await real_db_query(sql, params)

        asyncio.run(db_execute("UPDATE profiles SET firebase_uid = '' WHERE id = 'p422-bind-err'"))
        with patch("app.main.ensure_firebase_initialized", return_value=True), \
             patch("app.main.firebase_auth.verify_id_token", return_value=token_payload("fb-bind-err2", "binderr@kgkite.ac.in")), \
             patch("app.main.db_query", side_effect=fail_verify_read):
            r4 = self.client.get("/api/auth/me", headers={"Authorization": "Bearer h.p.s"})
            self.assertEqual(r4.status_code, 503)

        # 5. Another operation binds a different UID concurrently before CAS UPDATE -> 409
        async def race_other_uid(sql, params=None):
            if "UPDATE profiles SET firebase_uid" in sql:
                await real_db_execute("UPDATE profiles SET firebase_uid = 'fb-other-winner' WHERE id = 'p422-bind-race'")
            return await real_db_execute(sql, params)

        with patch("app.main.ensure_firebase_initialized", return_value=True), \
             patch("app.main.firebase_auth.verify_id_token", return_value=token_payload("fb-bind-loser", "bindrace@kgkite.ac.in")), \
             patch("app.main.db_execute", side_effect=race_other_uid):
            r5 = self.client.get("/api/auth/me", headers={"Authorization": "Bearer h.p.s"})
            self.assertEqual(r5.status_code, 409)

        # 6. Concurrent UID binding by the SAME UID -> CAS changes==0, verify read confirms same UID -> 200
        async def race_same_uid(sql, params=None):
            if "UPDATE profiles SET firebase_uid" in sql:
                await real_db_execute("UPDATE profiles SET firebase_uid = 'fb-bind-same' WHERE id = 'p422-bind-same'")
            return await real_db_execute(sql, params)

        with patch("app.main.ensure_firebase_initialized", return_value=True), \
             patch("app.main.firebase_auth.verify_id_token", return_value=token_payload("fb-bind-same", "bindsame@kgkite.ac.in")), \
             patch("app.main.db_execute", side_effect=race_same_uid):
            r6 = self.client.get("/api/auth/me", headers={"Authorization": "Bearer h.p.s"})
            self.assertEqual(r6.status_code, 200)
            self.assertEqual(r6.json()["firebase_uid"], "fb-bind-same")

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_23_combined_email_and_account_status_sync(self):
        """Phase 4.23: Combined email + role + activation/deactivation syncs all services fail-closed under CAS & retry."""
        import asyncio
        import httpx
        from app.main import ACCOUNT_SYNC_RETRY_STATE, SQLiteD1Client

        async def run_423():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p423-deact', 'fb-p423-deact', 'd1@kgkite.ac.in', 'P423 Deact', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p423-react', 'fb-p423-react', 'r1@kgkite.ac.in', 'P423 React', 'student', 0, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p423-role', 'fb-p423-role', 'ro1@kgkite.ac.in', 'P423 Role', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p423-nouid', NULL, 'nu1@kgkite.ac.in', 'P423 NoUID', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p423-conc', 'fb-p423-conc', 'c1@kgkite.ac.in', 'P423 Conc', 'student', 1, 'synced')")

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            docs_store = {
                "fb-p423-deact": {"id": "p423-deact", "firebase_uid": "fb-p423-deact", "email": "d1@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p423-react": {"id": "p423-react", "firebase_uid": "fb-p423-react", "email": "r1@kgkite.ac.in", "role": "student", "is_active": False},
                "fb-p423-role": {"id": "p423-role", "firebase_uid": "fb-p423-role", "email": "ro1@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p423-conc": {"id": "p423-conc", "firebase_uid": "fb-p423-conc", "email": "c1@kgkite.ac.in", "role": "student", "is_active": True},
            }
            fb_state = {}
            fb_calls = []

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            def rec_fb_update(uid, **kwargs):
                fb_calls.append((uid, dict(kwargs)))
                fb_state.setdefault(uid, {}).update(kwargs)

            def make_fs(fail_doc=None):
                fs = MagicMock()
                def doc_fn(doc_id):
                    doc = MagicMock()
                    snap = MagicMock()
                    snap.exists = doc_id in docs_store
                    snap.to_dict.return_value = dict(docs_store[doc_id]) if doc_id in docs_store else None
                    doc.get.return_value = snap
                    def upd_fn(data):
                        if fail_doc and doc_id == fail_doc:
                            raise RuntimeError("Firestore outage")
                        docs_store[doc_id].update(data)
                    doc.update.side_effect = upd_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"):

                    # 1. Email change + deactivation -> Firebase Auth email & disabled=True, Firestore email & is_active=False
                    fb_calls.clear()
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r1 = await ac.put("/api/profiles/p423-deact", json={"email": "d1.new@kgkite.ac.in", "is_active": False})
                        self.assertEqual(r1.status_code, 200)
                    self.assertEqual(fb_state["fb-p423-deact"]["email"], "d1.new@kgkite.ac.in")
                    self.assertTrue(fb_state["fb-p423-deact"]["disabled"])
                    self.assertEqual(docs_store["fb-p423-deact"]["email"], "d1.new@kgkite.ac.in")
                    self.assertFalse(docs_store["fb-p423-deact"]["is_active"])
                    self.assertTrue(all(uid == "fb-p423-deact" for uid, _ in fb_calls))

                    # 2. Email change + reactivation -> Firebase Auth email & disabled=False, Firestore email & is_active=True
                    fb_calls.clear()
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r2 = await ac.put("/api/profiles/p423-react", json={"email": "r1.new@kgkite.ac.in", "is_active": True})
                        self.assertEqual(r2.status_code, 200)
                    self.assertEqual(fb_state["fb-p423-react"]["email"], "r1.new@kgkite.ac.in")
                    self.assertFalse(fb_state["fb-p423-react"]["disabled"])
                    self.assertEqual(docs_store["fb-p423-react"]["email"], "r1.new@kgkite.ac.in")
                    self.assertTrue(docs_store["fb-p423-react"]["is_active"])

                    # 3 & 4. Email change + role change + deactivation -> all 3 synced
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r3 = await ac.put("/api/profiles/p423-role", json={"email": "ro1.new@kgkite.ac.in", "role": "faculty"})
                        self.assertEqual(r3.status_code, 200)
                    self.assertEqual(fb_state["fb-p423-role"]["email"], "ro1.new@kgkite.ac.in")
                    self.assertEqual(docs_store["fb-p423-role"]["email"], "ro1.new@kgkite.ac.in")
                    self.assertEqual(docs_store["fb-p423-role"]["role"], "faculty")

                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r4 = await ac.put("/api/profiles/p423-role", json={"email": "ro1.off@kgkite.ac.in", "role": "admin", "is_active": False})
                        self.assertEqual(r4.status_code, 200)
                    self.assertEqual(fb_state["fb-p423-role"]["email"], "ro1.off@kgkite.ac.in")
                    self.assertTrue(fb_state["fb-p423-role"]["disabled"])
                    self.assertEqual(docs_store["fb-p423-role"]["email"], "ro1.off@kgkite.ac.in")
                    self.assertEqual(docs_store["fb-p423-role"]["role"], "admin")
                    self.assertFalse(docs_store["fb-p423-role"]["is_active"])

                    # 5 & 6. Partial failure on deactivation + email (Firebase Auth update_user fails) -> 502, pending_disabled (sync_email=True), retry recovers
                    with patch("app.main.firebase_auth.update_user", side_effect=RuntimeError("FB Auth outage")), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r5 = await ac.put("/api/profiles/p423-react", json={"email": "r1.off@kgkite.ac.in", "is_active": False})
                        self.assertEqual(r5.status_code, 502)
                    st5 = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p423-react'"))[0]["auth_sync_status"])
                    self.assertEqual(st5["status"], "pending_disabled")
                    self.assertTrue(st5["sync_email"])

                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r5_ret = await ac.post("/api/profiles/p423-react/retry-sync")
                        self.assertEqual(r5_ret.status_code, 200)
                    self.assertEqual(fb_state["fb-p423-react"]["email"], "r1.off@kgkite.ac.in")
                    self.assertTrue(fb_state["fb-p423-react"]["disabled"])
                    self.assertEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p423-react'"))[0]["auth_sync_status"], "synced")

                    # 7 & 8. Reactivation + email fails on Firestore -> rolls back Firebase Auth, D1 stays 0, retry recovers
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs(fail_doc="fb-p423-react")):
                        r7 = await ac.put("/api/profiles/p423-react", json={"email": "r1.on@kgkite.ac.in", "is_active": True})
                        self.assertEqual(r7.status_code, 502)
                    self.assertTrue(fb_state["fb-p423-react"]["disabled"])
                    row7 = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'p423-react'"))[0]
                    self.assertEqual(row7["is_active"], 0)
                    self.assertEqual(json.loads(row7["auth_sync_status"])["status"], "pending_active")
                    self.assertTrue(json.loads(row7["auth_sync_status"])["sync_email"])

                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r7_ret = await ac.post("/api/profiles/p423-react/retry-sync")
                        self.assertEqual(r7_ret.status_code, 200)
                    self.assertEqual(fb_state["fb-p423-react"]["email"], "r1.on@kgkite.ac.in")
                    self.assertFalse(fb_state["fb-p423-react"]["disabled"])
                    self.assertEqual(docs_store["fb-p423-react"]["email"], "r1.on@kgkite.ac.in")
                    self.assertTrue(docs_store["fb-p423-react"]["is_active"])

                    # 9 & 10. Newer deactivation supersedes pending_active -> retry keeps disabled & syncs latest D1 email
                    await db_execute(
                        "UPDATE profiles SET is_active = 0, email = 'r1.final@kgkite.ac.in', auth_sync_status = ? WHERE id = 'p423-react'",
                        [json.dumps({"op": "disable", "status": "pending_disabled", "intended_active": 0, "sync_email": True, "attempts": 1, "in_progress": False}, separators=(",", ":"))],
                    )
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r9_ret = await ac.post("/api/profiles/p423-react/retry-sync")
                        self.assertEqual(r9_ret.status_code, 200)
                    self.assertTrue(fb_state["fb-p423-react"]["disabled"])
                    self.assertEqual(fb_state["fb-p423-react"]["email"], "r1.final@kgkite.ac.in")
                    self.assertFalse(docs_store["fb-p423-react"]["is_active"])
                    self.assertEqual(docs_store["fb-p423-react"]["email"], "r1.final@kgkite.ac.in")

                    # 11. Concurrent update supersedes combined deactivation+email op -> 409, never synced
                    shared_conn = SQLiteD1Client().conn
                    def supersede_during_fb(uid, **kwargs):
                        rec_fb_update(uid, **kwargs)
                        shared_conn.execute(
                            "UPDATE profiles SET auth_sync_status = ? WHERE id = 'p423-conc'",
                            [json.dumps({"op": "enable", "op_id": "newer-op", "status": "in_progress", "in_progress": True}, separators=(",", ":"))],
                        )
                        shared_conn.commit()
                    with patch("app.main.firebase_auth.update_user", side_effect=supersede_during_fb), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r_conc = await ac.put("/api/profiles/p423-conc", json={"email": "c1.new@kgkite.ac.in", "is_active": False})
                        self.assertEqual(r_conc.status_code, 409)
                    self.assertNotEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p423-conc'"))[0]["auth_sync_status"], "synced")

                    # 12. Missing UID on combined email + deactivation -> 409, zero external calls
                    fb_calls.clear()
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()) as mock_fs_none:
                        r_nouid = await ac.put("/api/profiles/p423-nouid", json={"email": "nu1.new@kgkite.ac.in", "is_active": False})
                        self.assertEqual(r_nouid.status_code, 409)
                    self.assertEqual(fb_calls, [])
                    mock_fs_none.assert_not_called()

        asyncio.run(asyncio.wait_for(run_423(), timeout=10.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_25_preserve_pending_email_across_operations(self):
        """Phase 4.25: Pending email sync is preserved across deactivation, reactivation, role change, delete, reconcile, and retry."""
        import asyncio
        import httpx
        from app.main import ACCOUNT_SYNC_RETRY_STATE, MAX_SYNC_RETRY_ATTEMPTS, _reconcile_external_to_latest_d1, db_execute as real_db_execute

        async def run_425():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            for pid, active in (
                ("p425-deact", 1),
                ("p425-react", 0),
                ("p425-role", 1),
                ("p425-del", 1),
                ("p425-rec", 1),
                ("p425-pdis", 0),
                ("p425-pact", 0),
                ("p425-fsfail", 1),
                ("p425-limit", 1),
                ("p425-dberr", 1),
            ):
                await db_execute(
                    "INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES (?, ?, ?, ?, 'student', ?, 'synced')",
                    [pid, f"fb-{pid}", f"{pid}@kgkite.ac.in", f"User {pid}", active],
                )
            await db_execute(
                "INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES ('p425-del-h', 'p425-del', 'c1', 1, 'returned', '2026-01-01T00:00:00Z')"
            )

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            docs_store = {
                f"fb-{pid}": {"id": pid, "firebase_uid": f"fb-{pid}", "email": f"{pid}@kgkite.ac.in", "role": "student", "is_active": bool(active)}
                for pid, active in (
                    ("p425-deact", 1), ("p425-react", 0), ("p425-role", 1), ("p425-del", 1),
                    ("p425-rec", 1), ("p425-pdis", 0), ("p425-pact", 0), ("p425-fsfail", 1),
                    ("p425-limit", 1), ("p425-dberr", 1),
                )
            }
            fb_state = {}

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            def rec_fb_update(uid, **kwargs):
                fb_state.setdefault(uid, {}).update(kwargs)

            def make_fs(fail_doc=None):
                fs = MagicMock()
                def doc_fn(doc_id):
                    doc = MagicMock()
                    snap = MagicMock()
                    snap.exists = doc_id in docs_store
                    snap.to_dict.return_value = dict(docs_store[doc_id]) if doc_id in docs_store else None
                    doc.get.return_value = snap
                    def upd_fn(data):
                        if fail_doc and doc_id == fail_doc:
                            raise RuntimeError("Firestore outage")
                        docs_store[doc_id].update(data)
                    doc.update.side_effect = upd_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"):

                    # 1. Email change fails -> subsequent deactivation (without email in body) completes email sync
                    with patch("app.main.firebase_auth.update_user", side_effect=RuntimeError("FB down")), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        self.assertEqual((await ac.put("/api/profiles/p425-deact", json={"email": "p425-deact.new@kgkite.ac.in"})).status_code, 502)
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        self.assertEqual((await ac.put("/api/profiles/p425-deact", json={"is_active": False})).status_code, 200)
                    self.assertEqual(fb_state["fb-p425-deact"]["email"], "p425-deact.new@kgkite.ac.in")
                    self.assertTrue(fb_state["fb-p425-deact"]["disabled"])
                    self.assertEqual(docs_store["fb-p425-deact"]["email"], "p425-deact.new@kgkite.ac.in")
                    self.assertFalse(docs_store["fb-p425-deact"]["is_active"])
                    self.assertEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p425-deact'"))[0]["auth_sync_status"], "synced")

                    # 2. Email change fails (on inactive user) -> subsequent reactivation completes email sync
                    with patch("app.main.firebase_auth.update_user", side_effect=RuntimeError("FB down")), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        self.assertEqual((await ac.put("/api/profiles/p425-react", json={"email": "p425-react.new@kgkite.ac.in"})).status_code, 502)
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        self.assertEqual((await ac.put("/api/profiles/p425-react", json={"is_active": True})).status_code, 200)
                    self.assertEqual(fb_state["fb-p425-react"]["email"], "p425-react.new@kgkite.ac.in")
                    self.assertFalse(fb_state["fb-p425-react"]["disabled"])
                    self.assertEqual(docs_store["fb-p425-react"]["email"], "p425-react.new@kgkite.ac.in")
                    self.assertTrue(docs_store["fb-p425-react"]["is_active"])
                    self.assertEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p425-react'"))[0]["auth_sync_status"], "synced")

                    # 3. Email change fails -> subsequent role change preserves & completes email sync + role
                    with patch("app.main.firebase_auth.update_user", side_effect=RuntimeError("FB down")), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        self.assertEqual((await ac.put("/api/profiles/p425-role", json={"email": "p425-role.new@kgkite.ac.in"})).status_code, 502)
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        self.assertEqual((await ac.put("/api/profiles/p425-role", json={"role": "faculty"})).status_code, 200)
                    self.assertEqual(fb_state["fb-p425-role"]["email"], "p425-role.new@kgkite.ac.in")
                    self.assertEqual(docs_store["fb-p425-role"]["email"], "p425-role.new@kgkite.ac.in")
                    self.assertEqual(docs_store["fb-p425-role"]["role"], "faculty")
                    self.assertEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p425-role'"))[0]["auth_sync_status"], "synced")

                    # 4. Email change fails -> delete_profile preserves & completes email sync
                    with patch("app.main.firebase_auth.update_user", side_effect=RuntimeError("FB down")), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        self.assertEqual((await ac.put("/api/profiles/p425-del", json={"email": "p425-del.new@kgkite.ac.in"})).status_code, 502)
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        self.assertEqual((await ac.delete("/api/profiles/p425-del")).status_code, 200)
                    self.assertEqual(fb_state["fb-p425-del"]["email"], "p425-del.new@kgkite.ac.in")
                    self.assertTrue(fb_state["fb-p425-del"]["disabled"])
                    self.assertEqual(docs_store["fb-p425-del"]["email"], "p425-del.new@kgkite.ac.in")
                    self.assertFalse(docs_store["fb-p425-del"]["is_active"])
                    self.assertEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p425-del'"))[0]["auth_sync_status"], "synced")

                    # 5 & 9. Email change fails -> reconciliation fails repeatedly -> pending_reconcile preserves sync_email=True
                    with patch("app.main.firebase_auth.update_user", side_effect=RuntimeError("FB down")), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        self.assertEqual((await ac.put("/api/profiles/p425-rec", json={"email": "p425-rec.new@kgkite.ac.in"})).status_code, 502)
                    prof_rec = (await db_query("SELECT * FROM profiles WHERE id = 'p425-rec'"))[0]
                    with patch("app.main.firebase_auth.update_user", side_effect=RuntimeError("Still down")), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        self.assertFalse(await _reconcile_external_to_latest_d1("p425-rec", prof_rec, "fb-p425-rec"))
                        self.assertFalse(await _reconcile_external_to_latest_d1("p425-rec", prof_rec, "fb-p425-rec"))
                    st_rec = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p425-rec'"))[0]["auth_sync_status"])
                    self.assertEqual(st_rec["status"], "pending_reconcile")
                    self.assertTrue(st_rec["sync_email"])

                    # 6. pending_disabled with sync_email=True followed by reactivation -> completes email + reactivation
                    await db_execute(
                        "UPDATE profiles SET email = 'p425-pdis.new@kgkite.ac.in', auth_sync_status = ? WHERE id = 'p425-pdis'",
                        [json.dumps({"op": "disable", "status": "pending_disabled", "intended_active": 0, "sync_email": True, "attempts": 1, "in_progress": False}, separators=(",", ":"))],
                    )
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        self.assertEqual((await ac.put("/api/profiles/p425-pdis", json={"is_active": True})).status_code, 200)
                    self.assertEqual(fb_state["fb-p425-pdis"]["email"], "p425-pdis.new@kgkite.ac.in")
                    self.assertFalse(fb_state["fb-p425-pdis"]["disabled"])
                    self.assertEqual(docs_store["fb-p425-pdis"]["email"], "p425-pdis.new@kgkite.ac.in")
                    self.assertTrue(docs_store["fb-p425-pdis"]["is_active"])

                    # 7. pending_active with sync_email=True followed by deactivation -> completes email + deactivation
                    await db_execute(
                        "UPDATE profiles SET email = 'p425-pact.new@kgkite.ac.in', auth_sync_status = ? WHERE id = 'p425-pact'",
                        [json.dumps({"op": "enable", "status": "pending_active", "intended_active": 1, "sync_email": True, "attempts": 1, "in_progress": False}, separators=(",", ":"))],
                    )
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        self.assertEqual((await ac.put("/api/profiles/p425-pact", json={"is_active": False})).status_code, 200)
                    self.assertEqual(fb_state["fb-p425-pact"]["email"], "p425-pact.new@kgkite.ac.in")
                    self.assertTrue(fb_state["fb-p425-pact"]["disabled"])
                    self.assertEqual(docs_store["fb-p425-pact"]["email"], "p425-pact.new@kgkite.ac.in")
                    self.assertFalse(docs_store["fb-p425-pact"]["is_active"])

                    # 8 & 11. FB Auth succeeds, FS fails -> subsequent deactivation preserves sync_email, and retry uses latest D1 email
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs(fail_doc="fb-p425-fsfail")):
                        self.assertEqual((await ac.put("/api/profiles/p425-fsfail", json={"email": "p425-fs1@kgkite.ac.in"})).status_code, 502)
                        self.assertEqual((await ac.put("/api/profiles/p425-fsfail", json={"is_active": False})).status_code, 502)
                    st_fsfail = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p425-fsfail'"))[0]["auth_sync_status"])
                    self.assertEqual(st_fsfail["status"], "pending_disabled")
                    self.assertTrue(st_fsfail["sync_email"])
                    await db_execute("UPDATE profiles SET email = 'p425-fs2@kgkite.ac.in' WHERE id = 'p425-fsfail'")
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        self.assertEqual((await ac.post("/api/profiles/p425-fsfail/retry-sync")).status_code, 200)
                    self.assertEqual(fb_state["fb-p425-fsfail"]["email"], "p425-fs2@kgkite.ac.in")
                    self.assertEqual(docs_store["fb-p425-fsfail"]["email"], "p425-fs2@kgkite.ac.in")

                    # 10 & 12 & 13. Email retry limit (429 at MAX_SYNC_RETRY_ATTEMPTS)
                    await db_execute(
                        "UPDATE profiles SET auth_sync_status = ? WHERE id = 'p425-limit'",
                        [json.dumps({"op": "email_sync", "status": "pending_email_sync", "sync_email": True, "attempts": MAX_SYNC_RETRY_ATTEMPTS, "in_progress": False}, separators=(",", ":"))],
                    )
                    r_lim = await ac.post("/api/profiles/p425-limit/retry-sync")
                    self.assertEqual(r_lim.status_code, 429)

                    # 14. D1 persistence failure during _persist_auth_sync_status -> 503, not marked synced
                    async def fail_persist_sync(sql, params=None):
                        if "SET auth_sync_status = ?" in sql and "pending_email_sync" in str(params):
                            raise RuntimeError("D1 persist outage")
                        return await real_db_execute(sql, params)
                    with patch("app.main.firebase_auth.update_user", side_effect=RuntimeError("FB down")), \
                         patch("app.main.db_execute", side_effect=fail_persist_sync):
                        r_dbe = await ac.put("/api/profiles/p425-dberr", json={"email": "p425-dberr.new@kgkite.ac.in"})
                        self.assertEqual(r_dbe.status_code, 503)
                    self.assertNotEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p425-dberr'"))[0]["auth_sync_status"], "synced")

        asyncio.run(asyncio.wait_for(run_425(), timeout=10.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_26_atomic_cas_reservations(self):
        """Phase 4.26: Atomic CAS reservations in update_profile and delete_profile prevent stale-snapshot overwrites."""
        import asyncio
        import httpx
        from app.main import ACCOUNT_SYNC_RETRY_STATE, SQLiteD1Client, db_execute as real_db_execute

        async def run_426():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            for pid, uid, sync_val in (
                ("p426-em-del", "fb-p426-ed", "synced"),
                ("p426-del-em", "fb-p426-de", "synced"),
                ("p426-role-em", "fb-p426-re", "synced"),
                ("p426-dual-upd", "fb-p426-du", "synced"),
                ("p426-dual-del", "fb-p426-dd", "synced"),
                ("p426-null-upd", "fb-p426-nu", None),
                ("p426-null-del", "fb-p426-nd", None),
                ("p426-keep-se", "fb-p426-ks", json.dumps({"op": "email_sync", "status": "pending_email_sync", "sync_email": True, "attempts": 1, "in_progress": False}, separators=(",", ":"))),
            ):
                await db_execute(
                    "INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES (?, ?, ?, ?, 'student', 1, ?)",
                    [pid, uid, f"{pid}@kgkite.ac.in", f"User {pid}", sync_val],
                )
            await db_execute(
                "INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES ('p426-hist', 'p426-keep-se', 'c1', 1, 'returned', '2026-01-01T00:00:00Z')"
            )

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            docs_store = {
                f"fb-{short}": {"id": pid, "firebase_uid": f"fb-{short}", "email": f"{pid}@kgkite.ac.in", "role": "student", "is_active": True}
                for pid, short in (
                    ("p426-em-del", "p426-ed"), ("p426-del-em", "p426-de"), ("p426-role-em", "p426-re"),
                    ("p426-dual-upd", "p426-du"), ("p426-dual-del", "p426-dd"),
                    ("p426-null-upd", "p426-nu"), ("p426-null-del", "p426-nd"), ("p426-keep-se", "p426-ks"),
                )
            }
            fb_calls = []
            fs_calls = []

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            def rec_fb_update(uid, **kwargs):
                fb_calls.append((uid, dict(kwargs)))

            def make_fs():
                fs = MagicMock()
                def doc_fn(doc_id):
                    doc = MagicMock()
                    snap = MagicMock()
                    snap.exists = doc_id in docs_store
                    snap.to_dict.return_value = dict(docs_store[doc_id]) if doc_id in docs_store else None
                    doc.get.return_value = snap
                    def upd_fn(data):
                        fs_calls.append((doc_id, dict(data)))
                        docs_store[doc_id].update(data)
                    doc.update.side_effect = upd_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs):

                    # 1, 6, 7, 8. Email sync reserves state while deletion uses stale snapshot -> deletion gets 409, zero FB/FS calls, profile stays active
                    shared_conn = SQLiteD1Client().conn
                    del_barrier = asyncio.Event()
                    del_resume = asyncio.Event()
                    async def stale_del_exec(sql, params=None):
                        if "SET is_active = 0, auth_sync_status = ?" in sql and params and params[1] == "p426-em-del":
                            shared_conn.execute(
                                "UPDATE profiles SET auth_sync_status = ? WHERE id = 'p426-em-del'",
                                [json.dumps({"op": "email_sync", "op_id": "win-em", "status": "in_progress", "sync_email": True, "in_progress": True}, separators=(",", ":"))],
                            )
                            shared_conn.commit()
                        return await real_db_execute(sql, params)

                    import app.main as main_mod_426
                    real_db_batch = main_mod_426.db_batch
                    async def stale_del_batch(stmts):
                        if stmts and "SET is_active = 0, auth_sync_status = ?" in stmts[0].sql and stmts[0].args and stmts[0].args[1] == "p426-em-del":
                            shared_conn.execute(
                                "UPDATE profiles SET auth_sync_status = ? WHERE id = 'p426-em-del'",
                                [json.dumps({"op": "email_sync", "op_id": "win-em", "status": "in_progress", "sync_email": True, "in_progress": True}, separators=(",", ":"))],
                            )
                            shared_conn.commit()
                        return await real_db_batch(stmts)

                    fb_calls.clear()
                    fs_calls.clear()
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main.db_execute", side_effect=stale_del_exec), \
                         patch("app.main.db_batch", side_effect=stale_del_batch):
                        r_del_stale = await ac.delete("/api/profiles/p426-em-del")
                        self.assertEqual(r_del_stale.status_code, 409)
                    self.assertEqual(fb_calls, [])
                    self.assertEqual(fs_calls, [])
                    row_ed = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'p426-em-del'"))[0]
                    self.assertEqual(row_ed["is_active"], 1)
                    self.assertEqual(json.loads(row_ed["auth_sync_status"])["op_id"], "win-em")

                    # 2, 6, 7. Deletion reserves state while email update uses stale snapshot -> email update gets 409, zero FB/FS calls
                    async def stale_em_exec(sql, params=None):
                        if "auth_sync_status = ?" in sql and "p426-del-em" in str(params):
                            shared_conn.execute(
                                "UPDATE profiles SET is_active = 0, auth_sync_status = ? WHERE id = 'p426-del-em'",
                                [json.dumps({"op": "disable", "op_id": "win-del", "status": "in_progress", "in_progress": True}, separators=(",", ":"))],
                            )
                            shared_conn.commit()
                        return await real_db_execute(sql, params)

                    fb_calls.clear()
                    fs_calls.clear()
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main.db_execute", side_effect=stale_em_exec):
                        r_em_stale = await ac.put("/api/profiles/p426-del-em", json={"email": "p426-de.new@kgkite.ac.in"})
                        self.assertEqual(r_em_stale.status_code, 409)
                    self.assertEqual(fb_calls, [])
                    self.assertEqual(fs_calls, [])
                    row_de = (await db_query("SELECT email, auth_sync_status FROM profiles WHERE id = 'p426-del-em'"))[0]
                    self.assertEqual(row_de["email"], "p426-del-em@kgkite.ac.in")
                    self.assertEqual(json.loads(row_de["auth_sync_status"])["op_id"], "win-del")

                    # 3. Role update races with email sync -> role update gets 409, zero FS calls
                    async def stale_role_exec(sql, params=None):
                        if "SET email = ?" in sql and "p426-role-em" in str(params):
                            shared_conn.execute(
                                "UPDATE profiles SET auth_sync_status = ? WHERE id = 'p426-role-em'",
                                [json.dumps({"op": "email_sync", "op_id": "win-em-role", "status": "in_progress", "in_progress": True}, separators=(",", ":"))],
                            )
                            shared_conn.commit()
                        return await real_db_execute(sql, params)

                    fs_calls.clear()
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main.db_execute", side_effect=stale_role_exec):
                        r_role_stale = await ac.put("/api/profiles/p426-role-em", json={"role": "faculty"})
                        self.assertEqual(r_role_stale.status_code, 409)
                    self.assertEqual(fs_calls, [])
                    self.assertEqual((await db_query("SELECT role FROM profiles WHERE id = 'p426-role-em'"))[0]["role"], "student")

                    # 4. Two simultaneous profile updates reading the same 'synced' snapshot -> one wins (200), one gets 409
                    u1_at_cas = asyncio.Event()
                    u2_reserved = asyncio.Event()
                    u_count = {"n": 0}
                    async def barrier_upd_exec(sql, params=None):
                        if "SET email = ?" in sql and "p426-dual-upd" in str(params):
                            u_count["n"] += 1
                            if u_count["n"] == 1:
                                u1_at_cas.set()
                                await u2_reserved.wait()
                            else:
                                res = await real_db_execute(sql, params)
                                u2_reserved.set()
                                return res
                        return await real_db_execute(sql, params)

                    with patch("app.main.firebase_auth.update_user", side_effect=RuntimeError("Transient")), \
                         patch("app.main.db_execute", side_effect=barrier_upd_exec):
                        t_u1 = asyncio.create_task(ac.put("/api/profiles/p426-dual-upd", json={"email": "u1@kgkite.ac.in"}))
                        await u1_at_cas.wait()
                        res_u2 = await ac.put("/api/profiles/p426-dual-upd", json={"email": "u2@kgkite.ac.in"})
                        res_u1 = await t_u1
                    # u2 reserved & transitioned to pending_email_sync (502); u1's stale CAS failed (409)
                    self.assertEqual(sorted([res_u1.status_code, res_u2.status_code]), [409, 502])

                    # 5. Two simultaneous deletion attempts reading the same 'synced' snapshot -> one wins, one gets 409
                    d1_at_cas = asyncio.Event()
                    d2_reserved = asyncio.Event()
                    d_count = {"n": 0}
                    async def barrier_del_exec(sql, params=None):
                        if "SET is_active = 0, auth_sync_status = ?" in sql and params and params[1] == "p426-dual-del":
                            d_count["n"] += 1
                            if d_count["n"] == 1:
                                d1_at_cas.set()
                                await d2_reserved.wait()
                            else:
                                res = await real_db_execute(sql, params)
                                d2_reserved.set()
                                return res
                        return await real_db_execute(sql, params)

                    async def barrier_del_batch(stmts):
                        if stmts and "SET is_active = 0, auth_sync_status = ?" in stmts[0].sql and stmts[0].args and stmts[0].args[1] == "p426-dual-del":
                            d_count["n"] += 1
                            if d_count["n"] == 1:
                                d1_at_cas.set()
                                await d2_reserved.wait()
                            else:
                                res = await real_db_batch(stmts)
                                d2_reserved.set()
                                return res
                        return await real_db_batch(stmts)

                    with patch("app.main.firebase_auth.update_user", side_effect=RuntimeError("Transient")), \
                         patch("app.main.db_execute", side_effect=barrier_del_exec), \
                         patch("app.main.db_batch", side_effect=barrier_del_batch):
                        t_d1 = asyncio.create_task(ac.delete("/api/profiles/p426-dual-del"))
                        await d1_at_cas.wait()
                        res_d2 = await ac.delete("/api/profiles/p426-dual-del")
                        res_d1 = await t_d1
                    self.assertEqual(sorted([res_d1.status_code, res_d2.status_code]), [409, 502])

                    # 9, 10, 11. Successful CAS preserves sync_email=True; older op failure/finalization cannot overwrite newer op
                    with patch("app.main.firebase_auth.update_user", side_effect=RuntimeError("FB outage")):
                        r_ks_del = await ac.delete("/api/profiles/p426-keep-se")
                        self.assertEqual(r_ks_del.status_code, 502)
                    st_ks = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p426-keep-se'"))[0]["auth_sync_status"])
                    self.assertEqual(st_ks["status"], "pending_disabled")
                    self.assertTrue(st_ks["sync_email"])

                    # 12. NULL original auth_sync_status handled by CAS in update_profile and delete_profile
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update):
                        r_nu = await ac.put("/api/profiles/p426-null-upd", json={"email": "nu@kgkite.ac.in"})
                        self.assertEqual(r_nu.status_code, 200)
                        r_nd = await ac.delete("/api/profiles/p426-null-del")
                        self.assertEqual(r_nd.status_code, 200)
                    self.assertEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p426-null-upd'"))[0]["auth_sync_status"], "synced")

                    # 13. Existing pending_disabled (sync_email=True) remains recoverable via retry-sync
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update):
                        r_ks_ret = await ac.post("/api/profiles/p426-keep-se/retry-sync")
                        self.assertEqual(r_ks_ret.status_code, 200)
                    self.assertEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p426-keep-se'"))[0]["auth_sync_status"], "synced")

        asyncio.run(asyncio.wait_for(run_426(), timeout=10.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_27_role_only_cas_reservation_and_ownership(self):
        """Phase 4.27: Role-only updates reserve a unique op_id via CAS, enforce op_id ownership, and preserve sync_email."""
        import asyncio
        import httpx
        from app.main import ACCOUNT_SYNC_RETRY_STATE, SQLiteD1Client, db_execute as real_db_execute

        async def run_427():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            for pid, uid, email, sync_val in (
                ("p427-race", "fb-p427-race", "race427@kgkite.ac.in", "synced"),
                ("p427-super", "fb-p427-super", "super427@kgkite.ac.in", "synced"),
                ("p427-email", "fb-p427-email", "email427.new@kgkite.ac.in", json.dumps({"op": "email_sync", "status": "pending_email_sync", "sync_email": True, "attempts": 1, "in_progress": False}, separators=(",", ":"))),
                ("p427-retry", "fb-p427-retry", "retry427@kgkite.ac.in", "synced"),
                ("p427-null", "fb-p427-null", "null427@kgkite.ac.in", None),
            ):
                await db_execute(
                    "INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES (?, ?, ?, ?, 'student', 1, ?)",
                    [pid, uid, email, f"User {pid}", sync_val],
                )

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            docs_store = {
                "fb-p427-race": {"id": "p427-race", "firebase_uid": "fb-p427-race", "email": "race427@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p427-super": {"id": "p427-super", "firebase_uid": "fb-p427-super", "email": "super427@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p427-email": {"id": "p427-email", "firebase_uid": "fb-p427-email", "email": "email427.old@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p427-retry": {"id": "p427-retry", "firebase_uid": "fb-p427-retry", "email": "retry427@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p427-null": {"id": "p427-null", "firebase_uid": "fb-p427-null", "email": "null427@kgkite.ac.in", "role": "student", "is_active": True},
            }
            fs_calls = []
            fb_calls = []

            def rec_fb_update(uid, **kwargs):
                fb_calls.append((uid, dict(kwargs)))

            def make_fs(fail_doc=None, on_update=None):
                fs = MagicMock()
                def doc_fn(doc_id):
                    doc = MagicMock()
                    snap = MagicMock()
                    snap.exists = doc_id in docs_store
                    snap.to_dict.return_value = dict(docs_store[doc_id]) if doc_id in docs_store else None
                    doc.get.return_value = snap
                    def upd_fn(data):
                        if on_update:
                            on_update(doc_id, data)
                        if fail_doc and doc_id == fail_doc:
                            raise RuntimeError("Firestore outage")
                        fs_calls.append((doc_id, dict(data)))
                        docs_store[doc_id].update(data)
                    doc.update.side_effect = upd_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True):

                    # 1, 2, 3. Two concurrent role-only updates reading the same 'synced' snapshot -> one wins, loser gets 409 with zero FB/FS calls
                    from app.main import _sync_role_to_external as real_sync_role
                    r1_at_cas = asyncio.Event()
                    r2_reserved = asyncio.Event()
                    r1_done = asyncio.Event()
                    r_count = {"n": 0}
                    async def barrier_role_exec(sql, params=None):
                        if "SET email = ?" in sql and "p427-race" in str(params):
                            r_count["n"] += 1
                            if r_count["n"] == 1:
                                r1_at_cas.set()
                                await r2_reserved.wait()
                            else:
                                res = await real_db_execute(sql, params)
                                r2_reserved.set()
                                return res
                        return await real_db_execute(sql, params)

                    async def barrier_sync_role(profile_id, target_profile, is_active_bool, op_id, attempt_num=1):
                        if profile_id == "p427-race":
                            await r1_done.wait()
                        return await real_sync_role(profile_id, target_profile, is_active_bool, op_id, attempt_num=attempt_num)

                    fs_calls.clear()
                    fb_calls.clear()
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.db_execute", side_effect=barrier_role_exec), \
                         patch("app.main._sync_role_to_external", side_effect=barrier_sync_role):
                        t_r1 = asyncio.create_task(ac.put("/api/profiles/p427-race", json={"role": "faculty"}))
                        await r1_at_cas.wait()
                        t_r2 = asyncio.create_task(ac.put("/api/profiles/p427-race", json={"role": "admin"}))
                        res_r1 = await t_r1
                        r1_done.set()
                        res_r2 = await t_r2
                    self.assertEqual(sorted([res_r1.status_code, res_r2.status_code]), [200, 409])
                    self.assertEqual(res_r1.status_code, 409)
                    self.assertEqual(res_r2.status_code, 200)
                    self.assertEqual(fb_calls, [])
                    # Only the winning request wrote to Firestore (exactly 1 update call)
                    self.assertEqual(len(fs_calls), 1)
                    self.assertEqual(docs_store["fb-p427-race"]["role"], "admin")
                    self.assertEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p427-race'"))[0]["auth_sync_status"], "synced")

                    # 4. Older role-only op superseded by a newer op during Firestore update -> 409, cannot overwrite newer op or mark synced
                    shared_conn = SQLiteD1Client().conn
                    def supersede_on_fs(doc_id, data):
                        if doc_id == "fb-p427-super":
                            shared_conn.execute(
                                "UPDATE profiles SET auth_sync_status = ? WHERE id = 'p427-super'",
                                [json.dumps({"op": "disable", "op_id": "newer-super-op", "status": "in_progress", "in_progress": True}, separators=(",", ":"))],
                            )
                            shared_conn.commit()
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs(on_update=supersede_on_fs)):
                        res_sup = await ac.put("/api/profiles/p427-super", json={"role": "faculty"})
                        self.assertEqual(res_sup.status_code, 409)
                    st_sup = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p427-super'"))[0]["auth_sync_status"])
                    self.assertEqual(st_sup["op_id"], "newer-super-op")

                    # 5. Role-only update when sync_email=true is pending -> preserves sync_email and syncs both email and role
                    fb_calls.clear()
                    fs_calls.clear()
                    with patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update), \
                         patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        res_em = await ac.put("/api/profiles/p427-email", json={"role": "faculty"})
                        self.assertEqual(res_em.status_code, 200)
                    self.assertEqual(fb_calls[-1][1]["email"], "email427.new@kgkite.ac.in")
                    self.assertEqual(docs_store["fb-p427-email"]["email"], "email427.new@kgkite.ac.in")
                    self.assertEqual(docs_store["fb-p427-email"]["role"], "faculty")
                    self.assertEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p427-email'"))[0]["auth_sync_status"], "synced")

                    # 6. Role-only Firestore failure -> recoverable pending_reconcile (op='role_sync'), retry uses latest D1 role
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(fail_doc="fb-p427-retry")):
                        res_rf = await ac.put("/api/profiles/p427-retry", json={"role": "faculty"})
                        self.assertEqual(res_rf.status_code, 502)
                    st_rf = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p427-retry'"))[0]["auth_sync_status"])
                    self.assertEqual(st_rf["op"], "role_sync")
                    self.assertEqual(st_rf["status"], "pending_reconcile")
                    self.assertFalse(st_rf["in_progress"])

                    await db_execute("UPDATE profiles SET role = 'admin' WHERE id = 'p427-retry'")
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        res_ret = await ac.post("/api/profiles/p427-retry/retry-sync")
                        self.assertEqual(res_ret.status_code, 200)
                    self.assertEqual(docs_store["fb-p427-retry"]["role"], "admin")
                    self.assertEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p427-retry'"))[0]["auth_sync_status"], "synced")

                    # 7. NULL initial auth_sync_status -> CAS reservation succeeds and marks synced
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        res_null = await ac.put("/api/profiles/p427-null", json={"role": "faculty"})
                        self.assertEqual(res_null.status_code, 200)
                    self.assertEqual(docs_store["fb-p427-null"]["role"], "faculty")
                    self.assertEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p427-null'"))[0]["auth_sync_status"], "synced")

        asyncio.run(asyncio.wait_for(run_427(), timeout=10.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_29_provisioning_operation_ownership(self):
        """Phase 4.29: _provision_firestore_profile owns a unique op_id, enforces CAS, and never overwrites newer ops."""
        import asyncio
        import httpx
        from app.main import ACCOUNT_SYNC_RETRY_STATE, SQLiteD1Client

        async def run_429():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            for pid, uid, sync_obj in (
                ("p429-em", "fb-p429-em", {"op": "provision_firestore", "status": "pending_firestore_provision", "intended_active": 1, "attempts": 1, "in_progress": False}),
                ("p429-role", "fb-p429-role", {"op": "provision_firestore", "status": "pending_firestore_provision", "intended_active": 1, "attempts": 1, "in_progress": False}),
                ("p429-deact", "fb-p429-deact", {"op": "provision_firestore", "status": "pending_firestore_provision", "intended_active": 1, "attempts": 1, "in_progress": False}),
                ("p429-del", "fb-p429-del", {"op": "provision_firestore", "status": "pending_firestore_provision", "intended_active": 1, "attempts": 1, "in_progress": False}),
                ("p429-dual", "fb-p429-dual", {"op": "provision_firestore", "status": "pending_firestore_provision", "intended_active": 1, "attempts": 1, "in_progress": False}),
                ("p429-sup", "fb-p429-sup", {"op": "provision_firestore", "status": "pending_firestore_provision", "intended_active": 1, "attempts": 1, "in_progress": False}),
                ("p429-rec", "fb-p429-rec", {"op": "provision_firestore", "status": "pending_firestore_provision", "intended_active": 1, "attempts": 1, "in_progress": False}),
                ("p429-se", "fb-p429-se", {"op": "provision_firestore", "status": "pending_firestore_provision", "intended_active": 1, "sync_email": True, "attempts": 1, "in_progress": False}),
            ):
                await db_execute(
                    "INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES (?, ?, ?, ?, 'student', 1, ?)",
                    [pid, uid, f"{pid}@kgkite.ac.in", f"User {pid}", json.dumps(sync_obj, separators=(",", ":"))],
                )

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            docs_store = {}
            shared_conn = SQLiteD1Client().conn

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            def make_fs(on_create=None, fail_doc=None):
                fs = MagicMock()
                def doc_fn(doc_id):
                    doc = MagicMock()
                    def get_fn():
                        from datetime import datetime, timezone
                        snap = MagicMock()
                        snap.exists = doc_id in docs_store
                        snap.to_dict.return_value = dict(docs_store[doc_id]) if doc_id in docs_store else None
                        snap.update_time = datetime(2026, 1, 1, tzinfo=timezone.utc) if snap.exists else None
                        return snap
                    doc.get.side_effect = get_fn
                    def create_fn(payload):
                        from datetime import datetime, timezone
                        from types import SimpleNamespace
                        if on_create:
                            on_create(doc_id, payload)
                        if fail_doc and doc_id == fail_doc:
                            raise RuntimeError("Firestore outage")
                        docs_store[doc_id] = dict(payload)
                        return SimpleNamespace(update_time=datetime(2026, 1, 1, tzinfo=timezone.utc))
                    def set_fn(data, merge=True):
                        docs_store.setdefault(doc_id, {}).update(data)
                    def upd_fn(data):
                        docs_store[doc_id].update(data)
                    def delete_fn(option=None):
                        docs_store.pop(doc_id, None)
                    doc.create.side_effect = create_fn
                    doc.set.side_effect = set_fn
                    doc.update.side_effect = upd_fn
                    doc.delete.side_effect = delete_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user"), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"):

                    # 1. Provisioning retry racing with email_sync -> provisioning sees D1 email/op_id change -> 409, email_sync preserved
                    def race_email_on_create(doc_id, payload):
                        if doc_id == "fb-p429-em":
                            shared_conn.execute(
                                "UPDATE profiles SET email = 'p429-em.new@kgkite.ac.in', auth_sync_status = ? WHERE id = 'p429-em'",
                                [json.dumps({"op": "email_sync", "op_id": "newer-em-op", "status": "pending_email_sync", "sync_email": True, "in_progress": False}, separators=(",", ":"))],
                            )
                            shared_conn.commit()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(on_create=race_email_on_create)):
                        r1 = await ac.post("/api/profiles/p429-em/retry-sync")
                        self.assertEqual(r1.status_code, 409)
                    st1 = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p429-em'"))[0]["auth_sync_status"])
                    self.assertEqual(st1["op_id"], "newer-em-op")

                    # 2. Provisioning retry racing with role update -> 409, newer role_sync preserved
                    def race_role_on_create(doc_id, payload):
                        if doc_id == "fb-p429-role":
                            shared_conn.execute(
                                "UPDATE profiles SET role = 'faculty', auth_sync_status = ? WHERE id = 'p429-role'",
                                [json.dumps({"op": "role_sync", "op_id": "newer-role-op", "status": "in_progress", "in_progress": True}, separators=(",", ":"))],
                            )
                            shared_conn.commit()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(on_create=race_role_on_create)):
                        r2 = await ac.post("/api/profiles/p429-role/retry-sync")
                        self.assertEqual(r2.status_code, 409)
                    st2 = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p429-role'"))[0]["auth_sync_status"])
                    self.assertEqual(st2["op_id"], "newer-role-op")

                    # 3. Provisioning retry racing with deactivation -> 409, D1 stays inactive, not synced
                    def race_deact_on_create(doc_id, payload):
                        if doc_id == "fb-p429-deact":
                            shared_conn.execute(
                                "UPDATE profiles SET is_active = 0, auth_sync_status = ? WHERE id = 'p429-deact'",
                                [json.dumps({"op": "disable", "op_id": "newer-dis-op", "status": "pending_disabled", "in_progress": False}, separators=(",", ":"))],
                            )
                            shared_conn.commit()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(on_create=race_deact_on_create)):
                        r3 = await ac.post("/api/profiles/p429-deact/retry-sync")
                        self.assertEqual(r3.status_code, 409)
                    row3 = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'p429-deact'"))[0]
                    self.assertEqual(row3["is_active"], 0)
                    self.assertNotEqual(row3["auth_sync_status"], "synced")

                    # 4. Provisioning retry racing with deletion -> 409, Firestore doc disabled fail-closed, D1 not recreated
                    def race_del_on_create(doc_id, payload):
                        if doc_id == "fb-p429-del":
                            shared_conn.execute("DELETE FROM profiles WHERE id = 'p429-del'")
                            shared_conn.commit()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(on_create=race_del_on_create)):
                        r4 = await ac.post("/api/profiles/p429-del/retry-sync")
                        self.assertEqual(r4.status_code, 409)
                    self.assertNotIn("fb-p429-del", docs_store)
                    self.assertEqual(await db_query("SELECT id FROM profiles WHERE id = 'p429-del'"), [])

                    # 5. Two concurrent provisioning retries via barrier -> one wins (200), one gets 409
                    from app.main import _provision_firestore_profile as real_prov_fn
                    p_barrier = asyncio.Event()
                    p_resume = asyncio.Event()
                    p_once = {"done": False}
                    async def paused_prov(profile_dict, expected_uid=None, max_attempts=2, op_id=None):
                        if profile_dict.get("id") == "p429-dual" and not p_once["done"]:
                            p_once["done"] = True
                            p_barrier.set()
                            await p_resume.wait()
                        return await real_prov_fn(profile_dict, expected_uid=expected_uid, max_attempts=max_attempts, op_id=op_id)

                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main._provision_firestore_profile", side_effect=paused_prov):
                        t_p1 = asyncio.create_task(ac.post("/api/profiles/p429-dual/retry-sync"))
                        await p_barrier.wait()
                        res_p2 = await ac.post("/api/profiles/p429-dual/retry-sync")
                        p_resume.set()
                        res_p1 = await t_p1
                    self.assertEqual(sorted([res_p1.status_code, res_p2.status_code]), [200, 409])
                    self.assertEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p429-dual'"))[0]["auth_sync_status"], "synced")

                    # 6. Superseded op_id alone (same role/active/email) -> 409, cannot overwrite newer op_id or mark synced
                    def supersede_op_only(doc_id, payload):
                        if doc_id == "fb-p429-sup":
                            shared_conn.execute(
                                "UPDATE profiles SET auth_sync_status = ? WHERE id = 'p429-sup'",
                                [json.dumps({"op": "email_sync", "op_id": "win-sup-op", "status": "in_progress", "sync_email": True, "in_progress": True}, separators=(",", ":"))],
                            )
                            shared_conn.commit()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(on_create=supersede_op_only)):
                        r6 = await ac.post("/api/profiles/p429-sup/retry-sync")
                        self.assertEqual(r6.status_code, 409)
                    st6 = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p429-sup'"))[0]["auth_sync_status"])
                    self.assertEqual(st6["op_id"], "win-sup-op")

                    # 7 & 9. Failed Firestore provisioning remains recoverable, and subsequent retry finalizes to synced
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(fail_doc="fb-p429-rec")):
                        r7_fail = await ac.post("/api/profiles/p429-rec/retry-sync")
                        self.assertEqual(r7_fail.status_code, 502)
                    st7 = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p429-rec'"))[0]["auth_sync_status"])
                    self.assertEqual(st7["status"], "pending_firestore_provision")
                    self.assertFalse(st7["in_progress"])
                    self.assertTrue(bool(st7.get("op_id")))

                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r7_ok = await ac.post("/api/profiles/p429-rec/retry-sync")
                        self.assertEqual(r7_ok.status_code, 200)
                    self.assertEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p429-rec'"))[0]["auth_sync_status"], "synced")

                    # 8. Pending sync_email=True is preserved after provisioning succeeds (does not mark synced)
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r8 = await ac.post("/api/profiles/p429-se/retry-sync")
                        self.assertEqual(r8.status_code, 200)
                    st8 = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p429-se'"))[0]["auth_sync_status"])
                    self.assertEqual(st8["status"], "pending_email_sync")
                    self.assertTrue(st8["sync_email"])

        asyncio.run(asyncio.wait_for(run_429(), timeout=10.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_30_existing_email_and_no_deleted_recreation(self):
        """Phase 4.30: AlreadyExists validates email (pending_email_sync on mismatch) and concurrent delete never upserts."""
        import asyncio
        import httpx
        from fastapi import HTTPException
        from app.main import ACCOUNT_SYNC_RETRY_STATE, SQLiteD1Client, _provision_firestore_profile

        class AlreadyExists(Exception):
            pass

        async def run_430():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p430-mismatch', 'fb-p430-mismatch', 'new430@kgkite.ac.in', 'P430 Mismatch', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p430-malformed', 'fb-p430-malformed', 'mal430@kgkite.ac.in', 'P430 Malformed', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p430-match', 'fb-p430-match', 'match430@kgkite.ac.in', 'P430 Match', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p430-del-miss', 'fb-p430-del-miss', 'delmiss430@kgkite.ac.in', 'P430 DelMiss', 'student', 1, 'synced')")

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            docs_store = {
                "fb-p430-mismatch": {"id": "p430-mismatch", "firebase_uid": "fb-p430-mismatch", "email": "old430@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p430-malformed": {"id": "p430-malformed", "firebase_uid": "fb-p430-malformed", "email": ["bad"], "role": "student", "is_active": True},
                "fb-p430-match": {"id": "p430-match", "firebase_uid": "fb-p430-match", "email": "match430@kgkite.ac.in", "role": "student", "is_active": True},
            }
            set_calls = []
            update_calls = []
            fb_emails = {}

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            def rec_fb_update(uid, **kwargs):
                fb_emails[uid] = kwargs.get("email")

            def make_fs(on_create=None, raise_already_exists_for=None):
                fs = MagicMock()
                def doc_fn(doc_id):
                    doc = MagicMock()
                    snap = MagicMock()
                    snap.exists = doc_id in docs_store
                    val = docs_store.get(doc_id)
                    snap.to_dict.return_value = dict(val) if isinstance(val, dict) else val
                    doc.get.return_value = snap
                    def create_fn(payload):
                        if raise_already_exists_for and doc_id in raise_already_exists_for:
                            raise AlreadyExists("exists")
                        if doc_id in docs_store:
                            raise AlreadyExists("exists")
                        if on_create:
                            on_create(doc_id, payload)
                        docs_store[doc_id] = dict(payload)
                    def set_fn(data, merge=True):
                        set_calls.append((doc_id, dict(data), merge))
                        docs_store.setdefault(doc_id, {}).update(data)
                    def upd_fn(data):
                        update_calls.append((doc_id, dict(data)))
                        docs_store[doc_id].update(data)
                    def delete_fn(option=None):
                        docs_store.pop(doc_id, None)
                    doc.create.side_effect = create_fn
                    doc.set.side_effect = set_fn
                    doc.update.side_effect = upd_fn
                    doc.delete.side_effect = delete_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user", side_effect=rec_fb_update):

                    # 1 & 2. Existing Firestore email mismatch -> 409, NOT marked synced, pending_email_sync persisted, no doc overwrite
                    update_calls.clear()
                    set_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        with self.assertRaises(HTTPException) as exc1:
                            await _provision_firestore_profile({"id": "p430-mismatch", "firebase_uid": "fb-p430-mismatch"})
                        self.assertEqual(exc1.exception.status_code, 409)
                    self.assertEqual(update_calls, [])
                    self.assertEqual(set_calls, [])
                    self.assertEqual(docs_store["fb-p430-mismatch"]["email"], "old430@kgkite.ac.in")
                    st1 = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p430-mismatch'"))[0]["auth_sync_status"])
                    self.assertEqual(st1["status"], "pending_email_sync")
                    self.assertTrue(st1["sync_email"])

                    # 3. Retry after mismatch converges Firebase Auth & Firestore to latest D1 email
                    await db_execute("UPDATE profiles SET email = 'latest430@kgkite.ac.in' WHERE id = 'p430-mismatch'")
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r_ret = await ac.post("/api/profiles/p430-mismatch/retry-sync")
                        self.assertEqual(r_ret.status_code, 200)
                    self.assertEqual(fb_emails["fb-p430-mismatch"], "latest430@kgkite.ac.in")
                    self.assertEqual(docs_store["fb-p430-mismatch"]["email"], "latest430@kgkite.ac.in")
                    self.assertEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p430-mismatch'"))[0]["auth_sync_status"], "synced")

                    # 4. Malformed non-string email in existing Firestore doc -> 409 FirestoreSchemaConflict, pending_firestore_provision
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        with self.assertRaises(HTTPException) as exc_mal:
                            await _provision_firestore_profile({"id": "p430-malformed", "firebase_uid": "fb-p430-malformed"})
                        self.assertEqual(exc_mal.exception.status_code, 409)
                    st_mal = json.loads((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p430-malformed'"))[0]["auth_sync_status"])
                    self.assertEqual(st_mal["err"], "FirestoreSchemaConflict")

                    # 5. Existing matching email -> succeeds and marks synced
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        await _provision_firestore_profile({"id": "p430-match", "firebase_uid": "fb-p430-match"})
                    self.assertEqual((await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'p430-match'"))[0]["auth_sync_status"], "synced")

                    # 6 & 7. Concurrent deletion when Firestore doc does NOT exist -> zero set() calls, zero update() calls, doc remains missing
                    shared_conn = SQLiteD1Client().conn
                    set_calls.clear()
                    update_calls.clear()
                    def delete_before_check(doc_id, payload):
                        if doc_id == "fb-p430-del-miss":
                            shared_conn.execute("DELETE FROM profiles WHERE id = 'p430-del-miss'")
                            shared_conn.commit()
                    # Simulate AlreadyExists where doc was deleted from both D1 and Firestore before post-check
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(on_create=delete_before_check)):
                        # First delete D1 inside on_create without adding to docs_store by raising AlreadyExists?
                        # Instead test direct _provision_firestore_profile where create() is a no-op and D1 is deleted
                        pass
                    await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p430-del-noop', 'fb-p430-del-noop', 'dn430@kgkite.ac.in', 'P430 DelNoop', 'student', 1, 'synced')")
                    def noop_fs():
                        fs = MagicMock()
                        def doc_fn(doc_id):
                            doc = MagicMock()
                            snap = MagicMock()
                            snap.exists = doc_id in docs_store
                            doc.get.return_value = snap
                            def create_noop(payload):
                                shared_conn.execute("DELETE FROM profiles WHERE id = 'p430-del-noop'")
                                shared_conn.commit()
                            doc.create.side_effect = create_noop
                            doc.set.side_effect = lambda d, merge=True: set_calls.append((doc_id, dict(d)))
                            doc.update.side_effect = lambda d: update_calls.append((doc_id, dict(d)))
                            return doc
                        fs.collection.return_value.document.side_effect = doc_fn
                        return fs
                    with patch("app.main._get_firestore_client", side_effect=noop_fs):
                        with self.assertRaises(HTTPException) as exc_del:
                            await _provision_firestore_profile({"id": "p430-del-noop", "firebase_uid": "fb-p430-del-noop"})
                        self.assertEqual(exc_del.exception.status_code, 409)
                    self.assertEqual(set_calls, [])
                    self.assertEqual(update_calls, [])
                    self.assertNotIn("fb-p430-del-noop", docs_store)

                    # 8. Delayed provisioning after deletion cannot recreate the deleted profile
                    with patch("app.main._get_firestore_client", side_effect=noop_fs):
                        with self.assertRaises(HTTPException) as exc_delayed:
                            await _provision_firestore_profile({"id": "p430-del-noop", "firebase_uid": "fb-p430-del-noop"})
                        self.assertEqual(exc_delayed.exception.status_code, 409)
                    self.assertNotIn("fb-p430-del-noop", docs_store)

        asyncio.run(asyncio.wait_for(run_430(), timeout=10.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_31_delete_after_concurrent_create(self):
        """Phase 4.31: Concurrent D1 deletion during provisioning deletes newly created Firestore doc idempotently."""
        import asyncio
        import httpx
        from fastapi import HTTPException
        from app.main import ACCOUNT_SYNC_RETRY_STATE, SQLiteD1Client, _provision_firestore_profile

        async def run_431():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p431-a', 'fb-p431-a', 'a431@kgkite.ac.in', 'P431 A', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p431-b', 'fb-p431-b', 'b431@kgkite.ac.in', 'P431 B', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p431-c', 'fb-p431-c', 'c431@kgkite.ac.in', 'P431 C', 'student', 1, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p431-e', 'fb-p431-e', 'e431@kgkite.ac.in', 'P431 E', 'student', 1, 'synced')")

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            docs_store = {
                "fb-p431-e": {"id": "p431-e", "firebase_uid": "fb-p431-e", "email": "e431@kgkite.ac.in", "role": "student", "is_active": True},
            }
            shared_conn = SQLiteD1Client().conn
            set_calls = []
            delete_calls = []

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            def make_fs(create_hook=None, fail_delete=False):
                fs = MagicMock()
                def doc_fn(doc_id):
                    doc = MagicMock()
                    def get_fn():
                        from datetime import datetime, timezone
                        snap = MagicMock()
                        snap.exists = doc_id in docs_store
                        snap.to_dict.return_value = dict(docs_store[doc_id]) if doc_id in docs_store else None
                        snap.update_time = datetime(2026, 1, 1, tzinfo=timezone.utc) if snap.exists else None
                        return snap
                    def create_fn(payload):
                        from datetime import datetime, timezone
                        from types import SimpleNamespace
                        if create_hook:
                            create_hook(doc_id, payload)
                        else:
                            docs_store[doc_id] = dict(payload)
                        return SimpleNamespace(update_time=datetime(2026, 1, 1, tzinfo=timezone.utc))
                    def delete_fn(option=None):
                        delete_calls.append(doc_id)
                        if fail_delete:
                            raise RuntimeError("Firestore delete outage")
                        docs_store.pop(doc_id, None)
                    def set_fn(data, merge=True):
                        set_calls.append((doc_id, dict(data), merge))
                    def upd_fn(data):
                        docs_store[doc_id].update(data)
                    doc.get.side_effect = get_fn
                    doc.create.side_effect = create_fn
                    doc.delete.side_effect = delete_fn
                    doc.set.side_effect = set_fn
                    doc.update.side_effect = upd_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user"), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"):

                    # Test A: Creation succeeds in Firestore, then D1 row is deleted -> cleanup deletes Firestore doc, raises 409, zero set() calls
                    def create_then_delete_d1(doc_id, payload):
                        docs_store[doc_id] = dict(payload)
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p431-a'")
                        shared_conn.commit()
                    set_calls.clear()
                    delete_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=create_then_delete_d1)):
                        with self.assertRaises(HTTPException) as exc_a:
                            await _provision_firestore_profile({"id": "p431-a", "firebase_uid": "fb-p431-a"})
                        self.assertEqual(exc_a.exception.status_code, 409)
                    self.assertNotIn("fb-p431-a", docs_store)
                    self.assertEqual(delete_calls, ["fb-p431-a"])
                    self.assertEqual(set_calls, [])

                    # Test B: Firestore document already absent when post-check detects D1 deletion -> raises 409 without error or recreation
                    def noop_create_and_delete_d1(doc_id, payload):
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p431-b'")
                        shared_conn.commit()
                    delete_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=noop_create_and_delete_d1)):
                        with self.assertRaises(HTTPException) as exc_b:
                            await _provision_firestore_profile({"id": "p431-b", "firebase_uid": "fb-p431-b"})
                        self.assertEqual(exc_b.exception.status_code, 409)
                    self.assertNotIn("fb-p431-b", docs_store)
                    self.assertEqual(delete_calls, [])

                    # Test C: Firestore delete failure -> raises 502 (not 200), not marked synced
                    def create_then_delete_c(doc_id, payload):
                        docs_store[doc_id] = dict(payload)
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p431-c'")
                        shared_conn.commit()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=create_then_delete_c, fail_delete=True)):
                        with self.assertRaises(HTTPException) as exc_c:
                            await _provision_firestore_profile({"id": "p431-c", "firebase_uid": "fb-p431-c"})
                        self.assertEqual(exc_c.exception.status_code, 502)

                    # Test D: Delayed retry / delayed provisioning after D1 deletion -> 404/409, zero Firestore doc created
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r_delayed = await ac.post("/api/profiles/p431-a/retry-sync")
                        self.assertEqual(r_delayed.status_code, 404)
                        with self.assertRaises(HTTPException) as exc_d:
                            await _provision_firestore_profile({"id": "p431-a", "firebase_uid": "fb-p431-a"})
                        self.assertEqual(exc_d.exception.status_code, 409)
                    self.assertNotIn("fb-p431-a", docs_store)

                    # Test E: Normal delete_profile still disables Firestore & deletes D1 row when zero history
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r_del = await ac.delete("/api/profiles/p431-e")
                        self.assertEqual(r_del.status_code, 200)
                    self.assertFalse(docs_store["fb-p431-e"]["is_active"])
                    self.assertEqual(await db_query("SELECT id FROM profiles WHERE id = 'p431-e'"), [])

        asyncio.run(asyncio.wait_for(run_431(), timeout=10.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_32_deletion_identity_and_precondition(self):
        """Phase 4.32: Concurrent deletion cleanup validates id, firebase_uid, op ownership, and last_update_time precondition."""
        import asyncio
        import httpx
        from fastapi import HTTPException
        from app.main import ACCOUNT_SYNC_RETRY_STATE, SQLiteD1Client, _provision_firestore_profile

        class FailedPrecondition(Exception):
            pass

        async def run_432():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            for pid, uid in (
                ("p432-ok", "fb-p432-ok"),
                ("p432-diffid", "fb-p432-diffid"),
                ("p432-diffuid", "fb-p432-diffuid"),
                ("p432-precond", "fb-p432-precond"),
                ("p432-absent", "fb-p432-absent"),
                ("p432-err", "fb-p432-err"),
                ("p432-reassign", "fb-p432-old-uid"),
                ("p432-recreate", "fb-p432-recreate"),
                ("p432-norm", "fb-p432-norm"),
            ):
                await db_execute(
                    "INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES (?, ?, ?, ?, 'student', 1, 'synced')",
                    [pid, uid, f"{pid}@kgkite.ac.in", f"User {pid}"],
                )

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            docs_store = {
                "fb-p432-norm": {"id": "p432-norm", "firebase_uid": "fb-p432-norm", "email": "p432-norm@kgkite.ac.in", "role": "student", "is_active": True},
            }
            doc_update_times = {}
            shared_conn = SQLiteD1Client().conn
            recorded_options = []

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            from datetime import datetime, timezone
            ts1 = datetime(2026, 1, 1, 0, 0, 1, tzinfo=timezone.utc)
            ts2 = datetime(2026, 1, 1, 0, 0, 2, tzinfo=timezone.utc)

            def make_fs(create_hook=None, fail_delete=False, bump_time_before_delete=False):
                fs = MagicMock()
                fs.write_option.side_effect = lambda last_update_time=None: ("LAST_UPDATE_OPT", last_update_time)
                def doc_fn(doc_id):
                    doc = MagicMock()
                    def get_fn():
                        snap = MagicMock()
                        snap.exists = doc_id in docs_store
                        snap.to_dict.return_value = dict(docs_store[doc_id]) if doc_id in docs_store else None
                        snap.update_time = doc_update_times.get(doc_id, ts1) if snap.exists else None
                        return snap
                    def create_fn(payload):
                        from types import SimpleNamespace
                        if create_hook:
                            create_hook(doc_id, payload)
                        else:
                            docs_store[doc_id] = dict(payload)
                            doc_update_times[doc_id] = ts1
                        return SimpleNamespace(update_time=ts1)
                    def delete_fn(option=None):
                        recorded_options.append((doc_id, option))
                        if fail_delete:
                            raise RuntimeError("Firestore delete outage")
                        if bump_time_before_delete:
                            doc_update_times[doc_id] = ts2
                        if option is not None and option[0] == "LAST_UPDATE_OPT" and option[1] != doc_update_times.get(doc_id):
                            raise FailedPrecondition("last_update_time mismatch")
                        docs_store.pop(doc_id, None)
                    def upd_fn(data):
                        docs_store[doc_id].update(data)
                    doc.get.side_effect = get_fn
                    doc.create.side_effect = create_fn
                    doc.delete.side_effect = delete_fn
                    doc.update.side_effect = upd_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user"), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"):

                    # 1. Correct identity & unchanged update_time -> deletion succeeds with last_update_time option
                    def hook_ok(doc_id, payload):
                        docs_store[doc_id] = dict(payload)
                        doc_update_times[doc_id] = ts1
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p432-ok'")
                        shared_conn.commit()
                    recorded_options.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_ok)):
                        with self.assertRaises(HTTPException) as exc1:
                            await _provision_firestore_profile({"id": "p432-ok", "firebase_uid": "fb-p432-ok"})
                        self.assertEqual(exc1.exception.status_code, 409)
                    self.assertNotIn("fb-p432-ok", docs_store)
                    self.assertEqual(recorded_options, [("fb-p432-ok", ("LAST_UPDATE_OPT", ts1))])

                    # 2. Different D1 profile ID in Firestore doc -> deletion refused, doc preserved
                    def hook_diff_id(doc_id, payload):
                        docs_store[doc_id] = {**payload, "id": "other-new-profile"}
                        doc_update_times[doc_id] = ts1
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p432-diffid'")
                        shared_conn.commit()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_diff_id)):
                        with self.assertRaises(HTTPException) as exc2:
                            await _provision_firestore_profile({"id": "p432-diffid", "firebase_uid": "fb-p432-diffid"})
                        self.assertEqual(exc2.exception.status_code, 409)
                    self.assertIn("fb-p432-diffid", docs_store)
                    self.assertEqual(docs_store["fb-p432-diffid"]["id"], "other-new-profile")

                    # 3. Different Firebase UID in Firestore doc -> deletion refused, doc preserved
                    def hook_diff_uid(doc_id, payload):
                        docs_store[doc_id] = {**payload, "firebase_uid": "fb-OTHER-USER"}
                        doc_update_times[doc_id] = ts1
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p432-diffuid'")
                        shared_conn.commit()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_diff_uid)):
                        with self.assertRaises(HTTPException) as exc3:
                            await _provision_firestore_profile({"id": "p432-diffuid", "firebase_uid": "fb-p432-diffuid"})
                        self.assertEqual(exc3.exception.status_code, 409)
                    self.assertIn("fb-p432-diffuid", docs_store)
                    self.assertEqual(docs_store["fb-p432-diffuid"]["firebase_uid"], "fb-OTHER-USER")

                    # 4. Changed Firestore update_time (FailedPrecondition) -> stale deletion refused (409), doc preserved
                    def hook_precond(doc_id, payload):
                        docs_store[doc_id] = dict(payload)
                        doc_update_times[doc_id] = ts1
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p432-precond'")
                        shared_conn.commit()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_precond, bump_time_before_delete=True)):
                        with self.assertRaises(HTTPException) as exc4:
                            await _provision_firestore_profile({"id": "p432-precond", "firebase_uid": "fb-p432-precond"})
                        self.assertEqual(exc4.exception.status_code, 409)
                    self.assertIn("fb-p432-precond", docs_store)

                    # 5. Document already absent -> cleanup succeeds without recreation
                    def hook_absent(doc_id, payload):
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p432-absent'")
                        shared_conn.commit()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_absent)):
                        with self.assertRaises(HTTPException) as exc5:
                            await _provision_firestore_profile({"id": "p432-absent", "firebase_uid": "fb-p432-absent"})
                        self.assertEqual(exc5.exception.status_code, 409)
                    self.assertNotIn("fb-p432-absent", docs_store)

                    # 6. Firestore delete failure -> 502, never synced
                    def hook_err(doc_id, payload):
                        docs_store[doc_id] = dict(payload)
                        doc_update_times[doc_id] = ts1
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p432-err'")
                        shared_conn.commit()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_err, fail_delete=True)):
                        with self.assertRaises(HTTPException) as exc6:
                            await _provision_firestore_profile({"id": "p432-err", "firebase_uid": "fb-p432-err"})
                        self.assertEqual(exc6.exception.status_code, 502)

                    # 7. UID reassignment: old profile deleted, new profile provisioned with new UID -> old cleanup cannot touch new UID's doc
                    docs_store["fb-p432-new-uid"] = {"id": "p432-new-owner", "firebase_uid": "fb-p432-new-uid", "email": "new@kgkite.ac.in", "role": "student", "is_active": True}
                    def hook_reassign(doc_id, payload):
                        docs_store[doc_id] = dict(payload)
                        doc_update_times[doc_id] = ts1
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p432-reassign'")
                        shared_conn.commit()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_reassign)):
                        with self.assertRaises(HTTPException) as exc7:
                            await _provision_firestore_profile({"id": "p432-reassign", "firebase_uid": "fb-p432-old-uid"})
                        self.assertEqual(exc7.exception.status_code, 409)
                    self.assertNotIn("fb-p432-old-uid", docs_store)
                    self.assertIn("fb-p432-new-uid", docs_store)

                    # 8. Profile recreation: doc replaced with newer updated_at -> old cleanup refuses to delete recreated doc
                    def hook_recreate(doc_id, payload):
                        docs_store[doc_id] = {**payload, "updated_at": "2099-01-01T00:00:00+00:00"}
                        doc_update_times[doc_id] = ts2
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p432-recreate'")
                        shared_conn.commit()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_recreate)):
                        with self.assertRaises(HTTPException) as exc8:
                            await _provision_firestore_profile({"id": "p432-recreate", "firebase_uid": "fb-p432-recreate"})
                        self.assertEqual(exc8.exception.status_code, 409)
                    self.assertIn("fb-p432-recreate", docs_store)
                    self.assertEqual(docs_store["fb-p432-recreate"]["updated_at"], "2099-01-01T00:00:00+00:00")

                    # 9. Normal account deletion still works
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r_norm = await ac.delete("/api/profiles/p432-norm")
                        self.assertEqual(r_norm.status_code, 200)
                    self.assertFalse(docs_store["fb-p432-norm"]["is_active"])
                    self.assertEqual(await db_query("SELECT id FROM profiles WHERE id = 'p432-norm'"), [])

        asyncio.run(asyncio.wait_for(run_432(), timeout=10.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_33_fail_closed_deletion_precondition(self):
        """Phase 4.33: Cleanup deletion never runs without a valid update_time and conditional write_option."""
        import asyncio
        from datetime import datetime, timezone
        from fastapi import HTTPException
        from app.main import ACCOUNT_SYNC_RETRY_STATE, SQLiteD1Client, _provision_firestore_profile

        async def run_433():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            for pid in ("p433-none-ts", "p433-bad-ts", "p433-opt-err", "p433-opt-none", "p433-no-wo"):
                await db_execute(
                    "INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES (?, ?, ?, ?, 'student', 1, 'synced')",
                    [pid, f"fb-{pid}", f"{pid}@kgkite.ac.in", f"User {pid}"],
                )

            docs_store = {}
            delete_calls = []
            shared_conn = SQLiteD1Client().conn

            def make_fs_custom(pid, update_time_val, write_option_mode="ok"):
                fs = MagicMock()
                if write_option_mode == "missing":
                    fs.write_option = None
                elif write_option_mode == "raise":
                    fs.write_option.side_effect = RuntimeError("write_option failure")
                elif write_option_mode == "none":
                    fs.write_option.return_value = None
                else:
                    fs.write_option.side_effect = lambda last_update_time=None: ("OPT", last_update_time)

                def doc_fn(doc_id):
                    doc = MagicMock()
                    def get_fn():
                        snap = MagicMock()
                        snap.exists = doc_id in docs_store
                        snap.to_dict.return_value = dict(docs_store[doc_id]) if doc_id in docs_store else None
                        snap.update_time = update_time_val
                        return snap
                    def create_fn(payload):
                        from types import SimpleNamespace
                        docs_store[doc_id] = dict(payload)
                        shared_conn.execute("DELETE FROM profiles WHERE id = ?", [pid])
                        shared_conn.commit()
                        return SimpleNamespace(update_time=datetime(2026, 1, 1, tzinfo=timezone.utc))
                    def delete_fn(*args, **kwargs):
                        delete_calls.append((doc_id, args, kwargs))
                        docs_store.pop(doc_id, None)
                    doc.get.side_effect = get_fn
                    doc.create.side_effect = create_fn
                    doc.delete.side_effect = delete_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            # 1. Missing update_time (None) -> refused (409), delete() NOT called, doc remains
            delete_calls.clear()
            with patch("app.main._get_firestore_client", side_effect=lambda: make_fs_custom("p433-none-ts", None)):
                with self.assertRaises(HTTPException) as exc1:
                    await _provision_firestore_profile({"id": "p433-none-ts", "firebase_uid": "fb-p433-none-ts"})
                self.assertEqual(exc1.exception.status_code, 409)
            self.assertEqual(delete_calls, [])
            self.assertIn("fb-p433-none-ts", docs_store)

            # 2. Invalid update_time (string / int / bool) -> refused (409), delete() NOT called, doc remains
            for bad_ts in ("not-a-timestamp", 12345, True):
                delete_calls.clear()
                docs_store.pop("fb-p433-bad-ts", None)
                await db_execute(
                    "INSERT OR REPLACE INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('p433-bad-ts', 'fb-p433-bad-ts', 'p433-bad-ts@kgkite.ac.in', 'Bad TS', 'student', 1, 'synced')"
                )
                with patch("app.main._get_firestore_client", side_effect=lambda b=bad_ts: make_fs_custom("p433-bad-ts", b)):
                    with self.assertRaises(HTTPException) as exc2:
                        await _provision_firestore_profile({"id": "p433-bad-ts", "firebase_uid": "fb-p433-bad-ts"})
                    self.assertEqual(exc2.exception.status_code, 409)
                self.assertEqual(delete_calls, [])
                self.assertIn("fb-p433-bad-ts", docs_store)

            # 3. write_option raises / returns None / unavailable -> refused (503), delete() NOT called, doc remains
            for pid, mode in (("p433-opt-err", "raise"), ("p433-opt-none", "none"), ("p433-no-wo", "missing")):
                delete_calls.clear()
                ts_ok = datetime(2026, 1, 1, tzinfo=timezone.utc)
                with patch("app.main._get_firestore_client", side_effect=lambda p=pid, m=mode: make_fs_custom(p, ts_ok, write_option_mode=m)):
                    with self.assertRaises(HTTPException) as exc3:
                        await _provision_firestore_profile({"id": pid, "firebase_uid": f"fb-{pid}"})
                    self.assertEqual(exc3.exception.status_code, 503)
                self.assertEqual(delete_calls, [])
                self.assertIn(f"fb-{pid}", docs_store)

            # 4. Static check: no unconditional doc_ref.delete() call in main.py
            main_path = os.path.abspath(os.path.join(os.path.dirname(__file__), "app", "main.py"))
            with open(main_path, "r", encoding="utf-8") as mf:
                main_src = mf.read()
            self.assertNotIn("doc_ref.delete()", main_src)

        asyncio.run(asyncio.wait_for(run_433(), timeout=10.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_34_stale_provisioning_cannot_delete_newer_doc(self):
        """Phase 4.34: Stale provisioning captures WriteResult.update_time and cannot delete a newer/replaced Firestore doc."""
        import asyncio
        from datetime import datetime, timezone
        from types import SimpleNamespace
        import httpx
        from fastapi import HTTPException
        from app.main import ACCOUNT_SYNC_RETRY_STATE, SQLiteD1Client, _provision_firestore_profile

        class FailedPrecondition(Exception):
            pass

        async def run_434():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            pids = (
                ("p434-ok", "fb-p434-ok"),
                ("p434-snapdiff", "fb-p434-snapdiff"),
                ("p434-replace", "fb-p434-replace"),
                ("p434-sameupd", "fb-p434-sameupd"),
                ("p434-diffid", "fb-p434-diffid"),
                ("p434-diffuid", "fb-p434-diffuid"),
                ("p434-nocrts", "fb-p434-nocrts"),
                ("p434-nosnapts", "fb-p434-nosnapts"),
                ("p434-woerr", "fb-p434-woerr"),
                ("p434-delerr", "fb-p434-delerr"),
                ("p434-absent", "fb-p434-absent"),
                ("p434-conc-a", "fb-p434-conc-a"),
                ("p434-conc-b", "fb-p434-conc-b"),
                ("p434-norm", "fb-p434-norm"),
            )
            for pid, uid in pids:
                await db_execute(
                    "INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES (?, ?, ?, ?, 'student', 1, 'synced')",
                    [pid, uid, f"{pid}@kgkite.ac.in", f"User {pid}"],
                )

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            ts_orig = datetime(2026, 2, 1, 0, 0, 1, tzinfo=timezone.utc)
            ts_newer = datetime(2026, 2, 1, 0, 0, 2, tzinfo=timezone.utc)
            ts_other = datetime(2026, 2, 1, 0, 0, 3, tzinfo=timezone.utc)

            docs_store = {
                "fb-p434-norm": {"id": "p434-norm", "firebase_uid": "fb-p434-norm", "email": "p434-norm@kgkite.ac.in", "role": "student", "is_active": True},
            }
            doc_update_times = {}
            delete_calls = []
            shared_conn = SQLiteD1Client().conn

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            def make_fs(
                create_hook=None,
                create_ts=ts_orig,
                return_missing_create_ts=False,
                override_snap_ts=None,
                missing_snap_ts=False,
                write_option_mode="ok",
                fail_delete_precond=False,
            ):
                fs = MagicMock()
                if write_option_mode == "raise":
                    fs.write_option.side_effect = RuntimeError("write_option failure")
                elif write_option_mode == "none":
                    fs.write_option.return_value = None
                else:
                    fs.write_option.side_effect = lambda last_update_time=None: ("LAST_UPDATE_OPT", last_update_time)

                def doc_fn(doc_id):
                    doc = MagicMock()

                    def get_fn():
                        snap = MagicMock()
                        snap.exists = doc_id in docs_store
                        snap.to_dict.return_value = dict(docs_store[doc_id]) if doc_id in docs_store else None
                        if not snap.exists or missing_snap_ts:
                            snap.update_time = None
                        elif override_snap_ts is not None:
                            snap.update_time = override_snap_ts
                        else:
                            snap.update_time = doc_update_times.get(doc_id)
                        return snap

                    def create_fn(payload):
                        if create_hook:
                            create_hook(doc_id, payload)
                        else:
                            docs_store[doc_id] = dict(payload)
                            doc_update_times[doc_id] = create_ts
                        if return_missing_create_ts:
                            return SimpleNamespace(update_time=None)
                        return SimpleNamespace(update_time=create_ts)

                    def delete_fn(option=None):
                        delete_calls.append((doc_id, option))
                        if fail_delete_precond:
                            raise FailedPrecondition("precondition failed")
                        if option is not None and option[0] == "LAST_UPDATE_OPT" and option[1] != doc_update_times.get(doc_id):
                            raise FailedPrecondition("last_update_time mismatch")
                        docs_store.pop(doc_id, None)
                        doc_update_times.pop(doc_id, None)

                    def upd_fn(data):
                        docs_store[doc_id].update(data)

                    doc.get.side_effect = get_fn
                    doc.create.side_effect = create_fn
                    doc.delete.side_effect = delete_fn
                    doc.update.side_effect = upd_fn
                    return doc

                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user"), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"):

                    # 1. Original creation timestamp matches snapshot -> cleanup deletes the owned document
                    def hook_ok(doc_id, payload):
                        docs_store[doc_id] = dict(payload)
                        doc_update_times[doc_id] = ts_orig
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p434-ok'")
                        shared_conn.commit()
                    delete_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_ok, create_ts=ts_orig)):
                        with self.assertRaises(HTTPException) as exc1:
                            await _provision_firestore_profile({"id": "p434-ok", "firebase_uid": "fb-p434-ok"})
                        self.assertEqual(exc1.exception.status_code, 409)
                    self.assertNotIn("fb-p434-ok", docs_store)
                    self.assertEqual(delete_calls, [("fb-p434-ok", ("LAST_UPDATE_OPT", ts_orig))])

                    # 2. Snapshot timestamp differs -> cleanup refuses deletion
                    def hook_snapdiff(doc_id, payload):
                        docs_store[doc_id] = dict(payload)
                        doc_update_times[doc_id] = ts_orig
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p434-snapdiff'")
                        shared_conn.commit()
                    delete_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_snapdiff, create_ts=ts_orig, override_snap_ts=ts_newer)):
                        with self.assertRaises(HTTPException) as exc2:
                            await _provision_firestore_profile({"id": "p434-snapdiff", "firebase_uid": "fb-p434-snapdiff"})
                        self.assertEqual(exc2.exception.status_code, 409)
                    self.assertEqual(delete_calls, [])
                    self.assertIn("fb-p434-snapdiff", docs_store)

                    # 3. Newer operation replaces the document with a different update_time -> old cleanup leaves it untouched
                    def hook_replace(doc_id, payload):
                        # Original create succeeded at ts_orig, then newer op replaced doc at ts_newer
                        docs_store[doc_id] = {**payload, "full_name": "Newer Owner Doc"}
                        doc_update_times[doc_id] = ts_newer
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p434-replace'")
                        shared_conn.commit()
                    delete_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_replace, create_ts=ts_orig)):
                        with self.assertRaises(HTTPException) as exc3:
                            await _provision_firestore_profile({"id": "p434-replace", "firebase_uid": "fb-p434-replace"})
                        self.assertEqual(exc3.exception.status_code, 409)
                    self.assertEqual(delete_calls, [])
                    self.assertIn("fb-p434-replace", docs_store)
                    self.assertEqual(docs_store["fb-p434-replace"]["full_name"], "Newer Owner Doc")

                    # 4. Newer operation replaces doc retaining exact same payload["updated_at"] -> old cleanup still leaves it untouched
                    def hook_same_updated_at(doc_id, payload):
                        docs_store[doc_id] = {**payload, "full_name": "Replaced Same updated_at"}
                        doc_update_times[doc_id] = ts_newer
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p434-sameupd'")
                        shared_conn.commit()
                    delete_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_same_updated_at, create_ts=ts_orig)):
                        with self.assertRaises(HTTPException) as exc4:
                            await _provision_firestore_profile({"id": "p434-sameupd", "firebase_uid": "fb-p434-sameupd"})
                        self.assertEqual(exc4.exception.status_code, 409)
                    self.assertEqual(delete_calls, [])
                    self.assertIn("fb-p434-sameupd", docs_store)
                    self.assertEqual(docs_store["fb-p434-sameupd"]["full_name"], "Replaced Same updated_at")

                    # 5. Different profile ID -> deletion refused
                    def hook_diff_id(doc_id, payload):
                        docs_store[doc_id] = {**payload, "id": "other-profile-id"}
                        doc_update_times[doc_id] = ts_orig
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p434-diffid'")
                        shared_conn.commit()
                    delete_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_diff_id, create_ts=ts_orig)):
                        with self.assertRaises(HTTPException) as exc5:
                            await _provision_firestore_profile({"id": "p434-diffid", "firebase_uid": "fb-p434-diffid"})
                        self.assertEqual(exc5.exception.status_code, 409)
                    self.assertEqual(delete_calls, [])
                    self.assertIn("fb-p434-diffid", docs_store)

                    # 6. Different Firebase UID -> deletion refused
                    def hook_diff_uid(doc_id, payload):
                        docs_store[doc_id] = {**payload, "firebase_uid": "fb-other-uid"}
                        doc_update_times[doc_id] = ts_orig
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p434-diffuid'")
                        shared_conn.commit()
                    delete_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_diff_uid, create_ts=ts_orig)):
                        with self.assertRaises(HTTPException) as exc6:
                            await _provision_firestore_profile({"id": "p434-diffuid", "firebase_uid": "fb-p434-diffuid"})
                        self.assertEqual(exc6.exception.status_code, 409)
                    self.assertEqual(delete_calls, [])
                    self.assertIn("fb-p434-diffuid", docs_store)

                    # 7. Missing creation update_time -> deletion refused
                    def hook_nocrts(doc_id, payload):
                        docs_store[doc_id] = dict(payload)
                        doc_update_times[doc_id] = ts_orig
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p434-nocrts'")
                        shared_conn.commit()
                    delete_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_nocrts, return_missing_create_ts=True)):
                        with self.assertRaises(HTTPException) as exc7:
                            await _provision_firestore_profile({"id": "p434-nocrts", "firebase_uid": "fb-p434-nocrts"})
                        self.assertEqual(exc7.exception.status_code, 409)
                    self.assertEqual(delete_calls, [])
                    self.assertIn("fb-p434-nocrts", docs_store)

                    # 8. Missing snapshot update_time -> deletion refused
                    def hook_nosnapts(doc_id, payload):
                        docs_store[doc_id] = dict(payload)
                        doc_update_times[doc_id] = ts_orig
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p434-nosnapts'")
                        shared_conn.commit()
                    delete_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_nosnapts, create_ts=ts_orig, missing_snap_ts=True)):
                        with self.assertRaises(HTTPException) as exc8:
                            await _provision_firestore_profile({"id": "p434-nosnapts", "firebase_uid": "fb-p434-nosnapts"})
                        self.assertEqual(exc8.exception.status_code, 409)
                    self.assertEqual(delete_calls, [])
                    self.assertIn("fb-p434-nosnapts", docs_store)

                    # 9. Conditional write-option creation failure -> deletion refused (503)
                    def hook_woerr(doc_id, payload):
                        docs_store[doc_id] = dict(payload)
                        doc_update_times[doc_id] = ts_orig
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p434-woerr'")
                        shared_conn.commit()
                    delete_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_woerr, create_ts=ts_orig, write_option_mode="raise")):
                        with self.assertRaises(HTTPException) as exc9:
                            await _provision_firestore_profile({"id": "p434-woerr", "firebase_uid": "fb-p434-woerr"})
                        self.assertEqual(exc9.exception.status_code, 503)
                    self.assertEqual(delete_calls, [])
                    self.assertIn("fb-p434-woerr", docs_store)

                    # 10. Conditional delete failure (FailedPrecondition) -> document remains and operation not marked synced
                    def hook_delerr(doc_id, payload):
                        docs_store[doc_id] = dict(payload)
                        doc_update_times[doc_id] = ts_orig
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p434-delerr'")
                        shared_conn.commit()
                    delete_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_delerr, create_ts=ts_orig, fail_delete_precond=True)):
                        with self.assertRaises(HTTPException) as exc10:
                            await _provision_firestore_profile({"id": "p434-delerr", "firebase_uid": "fb-p434-delerr"})
                        self.assertEqual(exc10.exception.status_code, 409)
                    self.assertIn("fb-p434-delerr", docs_store)

                    # 11. Missing document -> cleanup completes without recreating it
                    def hook_absent(doc_id, payload):
                        shared_conn.execute("DELETE FROM profiles WHERE id = 'p434-absent'")
                        shared_conn.commit()
                    delete_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(create_hook=hook_absent, create_ts=ts_orig)):
                        with self.assertRaises(HTTPException) as exc11:
                            await _provision_firestore_profile({"id": "p434-absent", "firebase_uid": "fb-p434-absent"})
                        self.assertEqual(exc11.exception.status_code, 409)
                    self.assertEqual(delete_calls, [])
                    self.assertNotIn("fb-p434-absent", docs_store)

                    # 12. Two concurrent provisioning operations do not share or overwrite each other's captured creation timestamp
                    gate_a = asyncio.Event()
                    gate_b = asyncio.Event()
                    import app.main as main_mod
                    orig_db_query = main_mod.db_query

                    async def gated_db_query(sql, params=None):
                        res = await orig_db_query(sql, params)
                        if params == ["p434-conc-a"] and "SELECT * FROM profiles WHERE id = ?" in sql and not res:
                            # Op A pauses at post-create cleanup until Op B finishes create() with ts_other
                            await gate_b.wait()
                        return res

                    def conc_create_hook(doc_id, payload):
                        docs_store[doc_id] = dict(payload)
                        if doc_id == "fb-p434-conc-a":
                            doc_update_times[doc_id] = ts_orig
                            shared_conn.execute("DELETE FROM profiles WHERE id = 'p434-conc-a'")
                            shared_conn.commit()
                            gate_a.set()
                        else:
                            doc_update_times[doc_id] = ts_other
                            shared_conn.execute("DELETE FROM profiles WHERE id = 'p434-conc-b'")
                            shared_conn.commit()
                            gate_b.set()

                    def conc_fs_factory():
                        fs = MagicMock()
                        fs.write_option.side_effect = lambda last_update_time=None: ("LAST_UPDATE_OPT", last_update_time)
                        def doc_fn(doc_id):
                            doc = MagicMock()
                            def get_fn():
                                snap = MagicMock()
                                snap.exists = doc_id in docs_store
                                snap.to_dict.return_value = dict(docs_store[doc_id]) if doc_id in docs_store else None
                                snap.update_time = doc_update_times.get(doc_id)
                                return snap
                            def create_fn(payload):
                                conc_create_hook(doc_id, payload)
                                ts_ret = ts_orig if doc_id == "fb-p434-conc-a" else ts_other
                                return SimpleNamespace(update_time=ts_ret)
                            def delete_fn(option=None):
                                delete_calls.append((doc_id, option))
                                docs_store.pop(doc_id, None)
                            doc.get.side_effect = get_fn
                            doc.create.side_effect = create_fn
                            doc.delete.side_effect = delete_fn
                            return doc
                        fs.collection.return_value.document.side_effect = doc_fn
                        return fs

                    delete_calls.clear()
                    async def run_b_after_a():
                        await gate_a.wait()
                        with self.assertRaises(HTTPException):
                            await _provision_firestore_profile({"id": "p434-conc-b", "firebase_uid": "fb-p434-conc-b"})

                    async def run_a():
                        with self.assertRaises(HTTPException):
                            await _provision_firestore_profile({"id": "p434-conc-a", "firebase_uid": "fb-p434-conc-a"})

                    with patch("app.main._get_firestore_client", side_effect=conc_fs_factory), \
                         patch("app.main.db_query", side_effect=gated_db_query):
                        await asyncio.gather(run_a(), run_b_after_a())
                    self.assertIn(("fb-p434-conc-a", ("LAST_UPDATE_OPT", ts_orig)), delete_calls)
                    self.assertIn(("fb-p434-conc-b", ("LAST_UPDATE_OPT", ts_other)), delete_calls)

                    # 13. Normal account deletion remains functional
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r_norm = await ac.delete("/api/profiles/p434-norm")
                        self.assertEqual(r_norm.status_code, 200)
                    self.assertFalse(docs_store["fb-p434-norm"]["is_active"])
                    self.assertEqual(await db_query("SELECT id FROM profiles WHERE id = 'p434-norm'"), [])

        asyncio.run(asyncio.wait_for(run_434(), timeout=10.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase4_35_durable_account_deletion_recovery(self):
        """Phase 4.35: Durable account_deletion_jobs recovery, atomic D1 txn, worker leases, and idempotent cleanup."""
        import asyncio
        from datetime import datetime, timezone, timedelta
        import httpx
        from fastapi import HTTPException
        from app.main import (
            ACCOUNT_SYNC_RETRY_STATE,
            SQLiteD1Client,
            Statement,
            _claim_and_run_deletion_job,
            _persist_deletion_job_state,
        )

        class FirebaseAuthNotFound(Exception):
            pass

        async def run_435():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            await db_execute("DELETE FROM account_deletion_jobs")
            for pid, uid in (
                ("p435-ok", "fb-p435-ok"),
                ("p435-fbfail", "fb-p435-fbfail"),
                ("p435-fsfail", "fb-p435-fsfail"),
                ("p435-crash", "fb-p435-crash"),
                ("p435-restart", "fb-p435-restart"),
                ("p435-conc", "fb-p435-conc"),
                ("p435-stale", "fb-p435-stale"),
                ("p435-recreate-uid", "fb-p435-old-uid"),
                ("p435-newdoc", "fb-p435-newdoc"),
                ("p435-absent", "fb-p435-absent"),
                ("p435-exhaust", "fb-p435-exhaust"),
                ("p435-rollback", "fb-p435-rollback"),
            ):
                await db_execute(
                    "INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES (?, ?, ?, ?, 'student', 1, 'synced')",
                    [pid, uid, f"{pid}@kgkite.ac.in", f"User {pid}"],
                )

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            ts1 = datetime(2026, 3, 1, 0, 0, 1, tzinfo=timezone.utc)
            docs_store = {
                "fb-p435-ok": {"id": "p435-ok", "firebase_uid": "fb-p435-ok", "email": "p435-ok@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p435-fbfail": {"id": "p435-fbfail", "firebase_uid": "fb-p435-fbfail", "email": "p435-fbfail@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p435-fsfail": {"id": "p435-fsfail", "firebase_uid": "fb-p435-fsfail", "email": "p435-fsfail@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p435-crash": {"id": "p435-crash", "firebase_uid": "fb-p435-crash", "email": "p435-crash@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p435-restart": {"id": "p435-restart", "firebase_uid": "fb-p435-restart", "email": "p435-restart@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p435-conc": {"id": "p435-conc", "firebase_uid": "fb-p435-conc", "email": "p435-conc@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p435-old-uid": {"id": "p435-recreate-uid", "firebase_uid": "fb-p435-old-uid", "email": "old@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p435-new-uid": {"id": "p435-recreated-new", "firebase_uid": "fb-p435-new-uid", "email": "new@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p435-newdoc": {"id": "p435-different-owner", "firebase_uid": "fb-p435-newdoc", "email": "newer@kgkite.ac.in", "role": "student", "is_active": True},
                "fb-p435-exhaust": {"id": "p435-exhaust", "firebase_uid": "fb-p435-exhaust", "email": "p435-exhaust@kgkite.ac.in", "role": "student", "is_active": True},
            }
            fb_users = {uid: {"disabled": False, "revoked": 0} for uid in (
                "fb-p435-ok", "fb-p435-fbfail", "fb-p435-fsfail", "fb-p435-crash",
                "fb-p435-restart", "fb-p435-conc", "fb-p435-old-uid", "fb-p435-new-uid",
                "fb-p435-newdoc", "fb-p435-exhaust",
            )}
            fs_set_calls = []
            fs_update_calls = []
            fb_update_calls = []

            def make_fb_get(missing_uids=()):
                def _get(uid):
                    if uid in missing_uids or uid not in fb_users:
                        raise FirebaseAuthNotFound("user_not_found")
                    u = MagicMock()
                    u.uid = uid
                    return u
                return _get

            def make_fb_upd(fail_uids=()):
                def _upd(uid, **kwargs):
                    fb_update_calls.append((uid, kwargs))
                    if uid in fail_uids:
                        raise RuntimeError("Firebase Auth outage")
                    fb_users[uid]["disabled"] = bool(kwargs.get("disabled", False))
                return _upd

            def make_fb_revoke():
                def _rev(uid):
                    fb_users[uid]["revoked"] += 1
                return _rev

            def make_fs(fail_uids=()):
                fs = MagicMock()
                fs.write_option.side_effect = lambda last_update_time=None: ("LAST_UPDATE_OPT", last_update_time)
                def doc_fn(doc_id):
                    doc = MagicMock()
                    def get_fn():
                        snap = MagicMock()
                        snap.exists = doc_id in docs_store
                        snap.to_dict.return_value = dict(docs_store[doc_id]) if doc_id in docs_store else None
                        snap.update_time = ts1 if snap.exists else None
                        return snap
                    def upd_fn(data, option=None):
                        fs_update_calls.append((doc_id, dict(data), option))
                        if doc_id in fail_uids:
                            raise RuntimeError("Firestore outage")
                        docs_store[doc_id].update(data)
                    def set_fn(data, merge=True):
                        fs_set_calls.append((doc_id, dict(data)))
                    doc.get.side_effect = get_fn
                    doc.update.side_effect = upd_fn
                    doc.set.side_effect = set_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True):

                    # 1. Successful account deletion and complete external cleanup
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.firebase_auth.get_user", side_effect=make_fb_get()), \
                         patch("app.main.firebase_auth.update_user", side_effect=make_fb_upd()), \
                         patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=make_fb_revoke()):
                        r1 = await ac.delete("/api/profiles/p435-ok")
                        self.assertEqual(r1.status_code, 200)
                        op1 = r1.json()["op_id"]
                    self.assertEqual(await db_query("SELECT id FROM profiles WHERE id = 'p435-ok'"), [])
                    job1 = (await db_query("SELECT * FROM account_deletion_jobs WHERE op_id = ?", [op1]))[0]
                    self.assertEqual(job1["status"], "completed")
                    self.assertEqual((job1["auth_done"], job1["firestore_done"]), (1, 1))
                    self.assertTrue(fb_users["fb-p435-ok"]["disabled"])
                    self.assertEqual(fb_users["fb-p435-ok"]["revoked"], 1)
                    self.assertFalse(docs_store["fb-p435-ok"]["is_active"])

                    # 2. Firebase Auth cleanup failure after D1 deletion -> durable pending job, retry completes only Auth
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.firebase_auth.get_user", side_effect=make_fb_get()), \
                         patch("app.main.firebase_auth.update_user", side_effect=make_fb_upd(fail_uids={"fb-p435-fbfail"})), \
                         patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=make_fb_revoke()):
                        r2 = await ac.delete("/api/profiles/p435-fbfail")
                        self.assertEqual(r2.status_code, 502)
                    # Simulate D1 profile row already deleted after crash/deletion
                    await db_execute("DELETE FROM profiles WHERE id = 'p435-fbfail'")
                    job2 = (await db_query("SELECT * FROM account_deletion_jobs WHERE profile_id = 'p435-fbfail'"))[0]
                    self.assertEqual(job2["status"], "pending")
                    self.assertEqual((job2["auth_done"], job2["firestore_done"]), (0, 1))
                    self.assertEqual(job2["last_error_category"], "RuntimeError")
                    fs_update_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.firebase_auth.get_user", side_effect=make_fb_get()), \
                         patch("app.main.firebase_auth.update_user", side_effect=make_fb_upd()), \
                         patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=make_fb_revoke()):
                        r2_retry = await ac.post(f"/api/account-deletions/{job2['op_id']}/retry")
                        self.assertEqual(r2_retry.status_code, 200)
                    # Firestore stage was already done so it wasn't re-run; Auth is now done
                    self.assertEqual(fs_update_calls, [])
                    self.assertTrue(fb_users["fb-p435-fbfail"]["disabled"])
                    job2_after = (await db_query("SELECT * FROM account_deletion_jobs WHERE op_id = ?", [job2["op_id"]]))[0]
                    self.assertEqual(job2_after["status"], "completed")

                    # 3. Firestore cleanup failure -> pending job (firestore_done=0), retry completes both
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(fail_uids={"fb-p435-fsfail"})), \
                         patch("app.main.firebase_auth.get_user", side_effect=make_fb_get()), \
                         patch("app.main.firebase_auth.update_user", side_effect=make_fb_upd()), \
                         patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=make_fb_revoke()):
                        r3 = await ac.delete("/api/profiles/p435-fsfail")
                        self.assertEqual(r3.status_code, 502)
                    job3 = (await db_query("SELECT * FROM account_deletion_jobs WHERE profile_id = 'p435-fsfail'"))[0]
                    self.assertEqual(job3["status"], "pending")
                    self.assertEqual(job3["firestore_done"], 0)
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.firebase_auth.get_user", side_effect=make_fb_get()), \
                         patch("app.main.firebase_auth.update_user", side_effect=make_fb_upd()), \
                         patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=make_fb_revoke()):
                        r3_retry = await ac.post(f"/api/account-deletions/{job3['op_id']}/retry")
                        self.assertEqual(r3_retry.status_code, 200)
                    self.assertFalse(docs_store["fb-p435-fsfail"]["is_active"])
                    self.assertTrue(fb_users["fb-p435-fsfail"]["disabled"])

                    # 4. Backend interruption after durable deletion intent is committed (expired lease) -> reclaimed and completed
                    expired_iso = (datetime.now(timezone.utc) - timedelta(minutes=10)).isoformat()
                    now_iso = datetime.now(timezone.utc).isoformat()
                    await db_execute("DELETE FROM profiles WHERE id = 'p435-crash'")
                    await db_execute(
                        """
                        INSERT INTO account_deletion_jobs (
                            op_id, profile_id, firebase_uid, deletion_mode,
                            requires_auth_cleanup, requires_firestore_cleanup,
                            auth_done, firestore_done, status, worker_token,
                            attempts, max_attempts, next_retry_at, lease_expires_at,
                            last_error_category, created_at, updated_at
                        ) VALUES ('op-435-crash', 'p435-crash', 'fb-p435-crash', 'delete', 1, 1, 0, 0, 'in_progress', 'crashed-worker', 1, 5, NULL, ?, NULL, ?, ?)
                        """,
                        [expired_iso, now_iso, now_iso],
                    )
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.firebase_auth.get_user", side_effect=make_fb_get()), \
                         patch("app.main.firebase_auth.update_user", side_effect=make_fb_upd()), \
                         patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=make_fb_revoke()):
                        r4 = await ac.post("/api/account-deletions/process-pending")
                        self.assertEqual(r4.status_code, 200)
                    job4 = (await db_query("SELECT * FROM account_deletion_jobs WHERE op_id = 'op-435-crash'"))[0]
                    self.assertEqual(job4["status"], "completed")
                    self.assertTrue(fb_users["fb-p435-crash"]["disabled"])
                    self.assertFalse(docs_store["fb-p435-crash"]["is_active"])

                    # 5. Retry after process restart using only the durable D1 record (profiles row gone, memory cleared)
                    await db_execute("DELETE FROM profiles WHERE id = 'p435-restart'")
                    await db_execute(
                        """
                        INSERT INTO account_deletion_jobs (
                            op_id, profile_id, firebase_uid, deletion_mode,
                            requires_auth_cleanup, requires_firestore_cleanup,
                            auth_done, firestore_done, status, worker_token,
                            attempts, max_attempts, next_retry_at, lease_expires_at,
                            last_error_category, created_at, updated_at
                        ) VALUES ('op-435-restart', 'p435-restart', 'fb-p435-restart', 'delete', 1, 1, 0, 0, 'pending', NULL, 1, 5, NULL, NULL, 'ProcessRestart', ?, ?)
                        """,
                        [now_iso, now_iso],
                    )
                    ACCOUNT_SYNC_RETRY_STATE.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.firebase_auth.get_user", side_effect=make_fb_get()), \
                         patch("app.main.firebase_auth.update_user", side_effect=make_fb_upd()), \
                         patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=make_fb_revoke()):
                        r5 = await ac.post("/api/profiles/p435-restart/retry-sync")
                        self.assertEqual(r5.status_code, 200)
                    self.assertEqual((await db_query("SELECT status FROM account_deletion_jobs WHERE op_id = 'op-435-restart'"))[0]["status"], "completed")

                    # 6. Repeated retry is idempotent (zero extra external calls)
                    fb_update_calls.clear()
                    fs_update_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.firebase_auth.get_user", side_effect=make_fb_get()), \
                         patch("app.main.firebase_auth.update_user", side_effect=make_fb_upd()), \
                         patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=make_fb_revoke()):
                        r6 = await ac.post("/api/account-deletions/op-435-restart/retry")
                        self.assertEqual(r6.status_code, 200)
                        self.assertTrue(r6.json().get("idempotent"))
                    self.assertEqual(fb_update_calls, [])
                    self.assertEqual(fs_update_calls, [])

                    # 7. Two workers attempt the same cleanup concurrently -> one claims & completes, second gets 409 or idempotent 200
                    await db_execute("DELETE FROM profiles WHERE id = 'p435-conc'")
                    await db_execute(
                        """
                        INSERT INTO account_deletion_jobs (
                            op_id, profile_id, firebase_uid, deletion_mode,
                            requires_auth_cleanup, requires_firestore_cleanup,
                            auth_done, firestore_done, status, worker_token,
                            attempts, max_attempts, next_retry_at, lease_expires_at,
                            last_error_category, created_at, updated_at
                        ) VALUES ('op-435-conc', 'p435-conc', 'fb-p435-conc', 'delete', 1, 1, 0, 0, 'pending', NULL, 1, 5, NULL, NULL, NULL, ?, ?)
                        """,
                        [now_iso, now_iso],
                    )
                    w1_started = asyncio.Event()
                    w2_checked = asyncio.Event()
                    def slow_fb_get(uid):
                        if uid == "fb-p435-conc":
                            w1_started.set()
                        u = MagicMock()
                        u.uid = uid
                        return u
                    async def run_w1():
                        return await ac.post("/api/account-deletions/op-435-conc/retry")
                    async def run_w2():
                        await w1_started.wait()
                        res = await ac.post("/api/account-deletions/op-435-conc/retry")
                        w2_checked.set()
                        return res
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.firebase_auth.get_user", side_effect=slow_fb_get), \
                         patch("app.main.firebase_auth.update_user", side_effect=make_fb_upd()), \
                         patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=make_fb_revoke()):
                        res_w1, res_w2 = await asyncio.gather(run_w1(), run_w2())
                    self.assertEqual(res_w1.status_code, 200)
                    self.assertIn(res_w2.status_code, (200, 409))
                    self.assertEqual((await db_query("SELECT attempts, status FROM account_deletion_jobs WHERE op_id = 'op-435-conc'"))[0]["status"], "completed")

                    # 8. Stale worker cannot overwrite newer worker status
                    await db_execute(
                        """
                        INSERT INTO account_deletion_jobs (
                            op_id, profile_id, firebase_uid, deletion_mode,
                            requires_auth_cleanup, requires_firestore_cleanup,
                            auth_done, firestore_done, status, worker_token,
                            attempts, max_attempts, next_retry_at, lease_expires_at,
                            last_error_category, created_at, updated_at
                        ) VALUES ('op-435-stale', 'p435-stale', 'fb-p435-stale', 'delete', 1, 1, 1, 1, 'in_progress', 'newer-worker-tok', 2, 5, NULL, ?, NULL, ?, ?)
                        """,
                        [now_iso, now_iso, now_iso],
                    )
                    with self.assertRaises(HTTPException) as exc_stale:
                        await _persist_deletion_job_state(
                            "op-435-stale",
                            "old-worker-tok",
                            auth_done=0,
                            firestore_done=0,
                            status="pending",
                            next_retry_at=now_iso,
                            last_error_category="StaleFailure",
                        )
                    self.assertEqual(exc_stale.exception.status_code, 409)
                    job8 = (await db_query("SELECT status, worker_token FROM account_deletion_jobs WHERE op_id = 'op-435-stale'"))[0]
                    self.assertEqual((job8["status"], job8["worker_token"]), ("in_progress", "newer-worker-tok"))

                    # 9. Recreated profile with a different UID is not affected
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.firebase_auth.get_user", side_effect=make_fb_get()), \
                         patch("app.main.firebase_auth.update_user", side_effect=make_fb_upd()), \
                         patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=make_fb_revoke()):
                        r9 = await ac.delete("/api/profiles/p435-recreate-uid")
                        self.assertEqual(r9.status_code, 200)
                    self.assertTrue(docs_store["fb-p435-new-uid"]["is_active"])
                    self.assertFalse(fb_users["fb-p435-new-uid"]["disabled"])

                    # 10. Newer Firestore document (same doc ID, different profile id) is not deleted or modified
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.firebase_auth.get_user", side_effect=make_fb_get()), \
                         patch("app.main.firebase_auth.update_user", side_effect=make_fb_upd()), \
                         patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=make_fb_revoke()):
                        r10 = await ac.delete("/api/profiles/p435-newdoc")
                        self.assertEqual(r10.status_code, 409)
                    self.assertTrue(docs_store["fb-p435-newdoc"]["is_active"])
                    self.assertEqual(docs_store["fb-p435-newdoc"]["id"], "p435-different-owner")

                    # 11. Missing external Auth user & Firestore document treated idempotently
                    fs_set_calls.clear()
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.firebase_auth.get_user", side_effect=make_fb_get(missing_uids={"fb-p435-absent"})), \
                         patch("app.main.firebase_auth.update_user", side_effect=make_fb_upd()), \
                         patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=make_fb_revoke()):
                        r11 = await ac.delete("/api/profiles/p435-absent")
                        self.assertEqual(r11.status_code, 200)
                    self.assertEqual(fs_set_calls, [])
                    self.assertNotIn("fb-p435-absent", docs_store)

                    # 12. Maximum retry limit and exhausted-operation handling
                    await db_execute("DELETE FROM profiles WHERE id = 'p435-exhaust'")
                    await db_execute(
                        """
                        INSERT INTO account_deletion_jobs (
                            op_id, profile_id, firebase_uid, deletion_mode,
                            requires_auth_cleanup, requires_firestore_cleanup,
                            auth_done, firestore_done, status, worker_token,
                            attempts, max_attempts, next_retry_at, lease_expires_at,
                            last_error_category, created_at, updated_at
                        ) VALUES ('op-435-exhaust', 'p435-exhaust', 'fb-p435-exhaust', 'delete', 1, 1, 0, 0, 'pending', NULL, 4, 5, NULL, NULL, 'RuntimeError', ?, ?)
                        """,
                        [now_iso, now_iso],
                    )
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(fail_uids={"fb-p435-exhaust"})), \
                         patch("app.main.firebase_auth.get_user", side_effect=make_fb_get()), \
                         patch("app.main.firebase_auth.update_user", side_effect=make_fb_upd()), \
                         patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=make_fb_revoke()):
                        r12_last = await ac.post("/api/account-deletions/op-435-exhaust/retry")
                        self.assertEqual(r12_last.status_code, 502)
                        job12 = (await db_query("SELECT status, attempts FROM account_deletion_jobs WHERE op_id = 'op-435-exhaust'"))[0]
                        self.assertEqual((job12["status"], job12["attempts"]), ("exhausted", 5))
                        r12_over = await ac.post("/api/account-deletions/op-435-exhaust/retry")
                        self.assertEqual(r12_over.status_code, 429)

                    # 13. D1 transaction rollback leaves no partial deletion state
                    with self.assertRaises(Exception):
                        await SQLiteD1Client().batch([
                            Statement("UPDATE profiles SET is_active = 0 WHERE id = 'p435-rollback'", []),
                            Statement("INSERT INTO account_deletion_jobs (op_id, profile_id, created_at, updated_at) VALUES ('op-rb', 'p435-rollback', 't', 't')", []),
                            Statement("INSERT INTO non_existent_table_to_force_rollback VALUES (1)", []),
                        ])
                    rb_prof = (await db_query("SELECT is_active FROM profiles WHERE id = 'p435-rollback'"))[0]
                    self.assertEqual(rb_prof["is_active"], 1)
                    self.assertEqual(await db_query("SELECT op_id FROM account_deletion_jobs WHERE op_id = 'op-rb'"), [])

        asyncio.run(asyncio.wait_for(run_435(), timeout=15.0))

    @patch.dict(os.environ, {"ENV": "production", "CRON_SECRET": "test-cron-secret-436"})
    def test_phase4_36_complete_deletion_atomicity_fencing_and_scheduler(self):
        """Phase 4.36: Atomic deletion intent, no-UID fencing, lease expiration, cron scheduler, and exhausted-job inspection."""
        import asyncio
        from datetime import datetime, timezone, timedelta
        from types import SimpleNamespace
        import httpx
        from fastapi import HTTPException
        import app.main as main_mod
        from app.main import (
            ACCOUNT_SYNC_RETRY_STATE,
            SQLiteD1Client,
            Statement,
            _assert_deletion_lease_active,
            _execute_account_deletion_cleanup,
            _persist_deletion_job_state,
        )

        async def run_436():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            await db_execute("DELETE FROM account_deletion_jobs")
            for pid, uid in (
                ("p436-atom-ok", "fb-p436-atom-ok"),
                ("p436-ins0", "fb-p436-ins0"),
                ("p436-dup-hist", "fb-p436-dup-hist"),
                ("p436-conc-del", "fb-p436-conc-del"),
                ("p436-stale-del", "fb-p436-stale-del"),
                ("p436-nouid-ok", ""),
                ("p436-nouid-opchg", ""),
                ("p436-nouid-react", ""),
                ("p436-nouid-recreate", ""),
                ("p436-lease-exp", "fb-p436-lease-exp"),
                ("p436-cron-due", "fb-p436-cron-due"),
                ("p436-cron-future", "fb-p436-cron-future"),
                ("p436-cron-fail", "fb-p436-cron-fail"),
                ("p436-exhausted", "fb-p436-exhausted"),
            ):
                await db_execute(
                    "INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES (?, ?, ?, ?, 'student', 1, 'synced')",
                    [pid, uid, f"{pid}@kgkite.ac.in", f"User {pid}"],
                )
            await db_execute(
                "INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES ('req-436-hist', 'p436-dup-hist', 'c1', 1, 'returned', '2026-01-01T00:00:00Z')"
            )

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            ts1 = datetime(2026, 3, 2, 0, 0, 1, tzinfo=timezone.utc)
            docs_store = {
                f"fb-{p}": {"id": p, "firebase_uid": f"fb-{p}", "email": f"{p}@kgkite.ac.in", "role": "student", "is_active": True}
                for p in (
                    "p436-atom-ok", "p436-dup-hist", "p436-conc-del",
                    "p436-lease-exp", "p436-cron-due", "p436-cron-future", "p436-cron-fail",
                )
            }
            fb_users = {k: {"disabled": False, "revoked": 0} for k in docs_store}

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            def make_fs(fail_uids=()):
                fs = MagicMock()
                fs.write_option.side_effect = lambda last_update_time=None: ("LAST_UPDATE_OPT", last_update_time)
                def doc_fn(doc_id):
                    doc = MagicMock()
                    def get_fn():
                        snap = MagicMock()
                        snap.exists = doc_id in docs_store
                        snap.to_dict.return_value = dict(docs_store[doc_id]) if doc_id in docs_store else None
                        snap.update_time = ts1 if snap.exists else None
                        return snap
                    def upd_fn(data, option=None):
                        if doc_id in fail_uids:
                            raise RuntimeError("Firestore outage")
                        docs_store[doc_id].update(data)
                    doc.get.side_effect = get_fn
                    doc.update.side_effect = upd_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user", side_effect=lambda uid, **kw: fb_users.setdefault(uid, {}).update({"disabled": bool(kw.get("disabled"))})), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=lambda uid: fb_users.setdefault(uid, {}).update({"revoked": fb_users.get(uid, {}).get("revoked", 0) + 1})):

                    # 1. Atomicity: successful atomic deletion-intent creation & completion
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r_ok = await ac.delete("/api/profiles/p436-atom-ok")
                        self.assertEqual(r_ok.status_code, 200)
                        op_ok = r_ok.json()["op_id"]
                    self.assertEqual((await db_query("SELECT status FROM account_deletion_jobs WHERE op_id = ?", [op_ok]))[0]["status"], "completed")

                    # 2. Atomicity: recovery-job insert affecting 0 rows triggers in-transaction SQLite rollback (no compensating update)
                    real_batch = main_mod.db_batch
                    async def zero_insert_batch(stmts):
                        if len(stmts) >= 3 and "INSERT INTO account_deletion_jobs" in stmts[1].sql and stmts[0].args and "p436-ins0" in stmts[0].args:
                            modified = [
                                stmts[0],
                                Statement(stmts[1].sql + " AND 0 = 1", stmts[1].args),
                                stmts[2],
                            ]
                            return await real_batch(modified)
                        return await real_batch(stmts)
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.db_batch", side_effect=zero_insert_batch):
                        r_ins0 = await ac.delete("/api/profiles/p436-ins0")
                        self.assertEqual(r_ins0.status_code, 500)
                    prof_ins0 = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'p436-ins0'"))[0]
                    self.assertEqual((prof_ins0["is_active"], prof_ins0["auth_sync_status"]), (1, "synced"))

                    # 3. Duplicate deletion requests: completed deactivate job returns 200 idempotent without duplicate job
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r_dup1 = await ac.delete("/api/profiles/p436-dup-hist")
                        self.assertEqual(r_dup1.status_code, 200)
                        r_dup2 = await ac.delete("/api/profiles/p436-dup-hist")
                        self.assertEqual(r_dup2.status_code, 200)
                        self.assertTrue(r_dup2.json().get("idempotent"))
                    self.assertEqual(len(await db_query("SELECT op_id FROM account_deletion_jobs WHERE profile_id = 'p436-dup-hist'")), 1)

                    # 4. Concurrent deletion requests for same profile -> one wins, one gets 409
                    c1_at_batch = asyncio.Event()
                    c2_done = asyncio.Event()
                    c_cnt = {"n": 0}
                    async def conc_del_batch(stmts):
                        if stmts and stmts[0].args and "p436-conc-del" in stmts[0].args:
                            c_cnt["n"] += 1
                            if c_cnt["n"] == 1:
                                c1_at_batch.set()
                                await c2_done.wait()
                            else:
                                r = await real_batch(stmts)
                                c2_done.set()
                                return r
                        return await real_batch(stmts)
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.db_batch", side_effect=conc_del_batch):
                        t_c1 = asyncio.create_task(ac.delete("/api/profiles/p436-conc-del"))
                        await c1_at_batch.wait()
                        r_c2 = await ac.delete("/api/profiles/p436-conc-del")
                        r_c1 = await t_c1
                    self.assertEqual(sorted([r_c1.status_code, r_c2.status_code]), [200, 409])

                    # 5. Newer operation wins over stale deletion request
                    shared_conn = SQLiteD1Client().conn
                    async def stale_win_batch(stmts):
                        if stmts and stmts[0].args and "p436-stale-del" in stmts[0].args:
                            shared_conn.execute(
                                "UPDATE profiles SET auth_sync_status = ? WHERE id = 'p436-stale-del'",
                                [json.dumps({"op": "email_sync", "op_id": "newer-op-436", "status": "in_progress"})],
                            )
                            shared_conn.commit()
                        return await real_batch(stmts)
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.db_batch", side_effect=stale_win_batch):
                        r_stale = await ac.delete("/api/profiles/p436-stale-del")
                        self.assertEqual(r_stale.status_code, 409)
                    self.assertEqual(await db_query("SELECT op_id FROM account_deletion_jobs WHERE profile_id = 'p436-stale-del'"), [])

                    # 6. No-Firebase-UID: valid deletion succeeds and removes profile
                    r_nouid_ok = await ac.delete("/api/profiles/p436-nouid-ok")
                    self.assertEqual(r_nouid_ok.status_code, 200)
                    self.assertEqual(await db_query("SELECT id FROM profiles WHERE id = 'p436-nouid-ok'"), [])

                    # 7. No-Firebase-UID: op_id / auth_sync_status changed before cleanup -> 409 conflict, newer profile untouched
                    now_iso = datetime.now(timezone.utc).isoformat()
                    fut_iso = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
                    await db_execute(
                        "UPDATE profiles SET is_active = 0, auth_sync_status = ? WHERE id = 'p436-nouid-opchg'",
                        [json.dumps({"op": "email_sync", "op_id": "newer-op-nouid", "status": "in_progress"})],
                    )
                    await db_execute(
                        """
                        INSERT INTO account_deletion_jobs (
                            op_id, profile_id, firebase_uid, deletion_mode,
                            requires_auth_cleanup, requires_firestore_cleanup,
                            auth_done, firestore_done, status, worker_token,
                            attempts, max_attempts, lease_expires_at, created_at, updated_at
                        ) VALUES ('op-436-nouid-chg', 'p436-nouid-opchg', '', 'delete', 0, 0, 1, 1, 'in_progress', 'wt-nouid-1', 1, 5, ?, ?, ?)
                        """,
                        [fut_iso, now_iso, now_iso],
                    )
                    with self.assertRaises(HTTPException) as exc_nouid_chg:
                        await _execute_account_deletion_cleanup("op-436-nouid-chg", "wt-nouid-1")
                    self.assertEqual(exc_nouid_chg.exception.status_code, 409)
                    self.assertEqual(len(await db_query("SELECT id FROM profiles WHERE id = 'p436-nouid-opchg'")), 1)

                    # 8. No-Firebase-UID: concurrent reactivation before cleanup -> 409, reactivated profile untouched
                    await db_execute("UPDATE profiles SET is_active = 1, auth_sync_status = 'synced' WHERE id = 'p436-nouid-react'")
                    await db_execute(
                        """
                        INSERT INTO account_deletion_jobs (
                            op_id, profile_id, firebase_uid, deletion_mode,
                            requires_auth_cleanup, requires_firestore_cleanup,
                            auth_done, firestore_done, status, worker_token,
                            attempts, max_attempts, lease_expires_at, created_at, updated_at
                        ) VALUES ('op-436-nouid-react', 'p436-nouid-react', '', 'delete', 0, 0, 1, 1, 'in_progress', 'wt-nouid-2', 1, 5, ?, ?, ?)
                        """,
                        [fut_iso, now_iso, now_iso],
                    )
                    with self.assertRaises(HTTPException) as exc_nouid_react:
                        await _execute_account_deletion_cleanup("op-436-nouid-react", "wt-nouid-2")
                    self.assertEqual(exc_nouid_react.exception.status_code, 409)
                    self.assertEqual((await db_query("SELECT is_active FROM profiles WHERE id = 'p436-nouid-react'"))[0]["is_active"], 1)

                    # 9. No-Firebase-UID: profile recreated with same ID and a new firebase_uid -> 409, recreated profile untouched
                    await db_execute(
                        "UPDATE profiles SET is_active = 1, firebase_uid = 'fb-new-recreated-436', auth_sync_status = 'synced' WHERE id = 'p436-nouid-recreate'"
                    )
                    await db_execute(
                        """
                        INSERT INTO account_deletion_jobs (
                            op_id, profile_id, firebase_uid, deletion_mode,
                            requires_auth_cleanup, requires_firestore_cleanup,
                            auth_done, firestore_done, status, worker_token,
                            attempts, max_attempts, lease_expires_at, created_at, updated_at
                        ) VALUES ('op-436-nouid-rec', 'p436-nouid-recreate', '', 'delete', 0, 0, 1, 1, 'in_progress', 'wt-nouid-3', 1, 5, ?, ?, ?)
                        """,
                        [fut_iso, now_iso, now_iso],
                    )
                    with self.assertRaises(HTTPException) as exc_nouid_rec:
                        await _execute_account_deletion_cleanup("op-436-nouid-rec", "wt-nouid-3")
                    self.assertEqual(exc_nouid_rec.exception.status_code, 409)
                    rec_prof = (await db_query("SELECT firebase_uid, is_active FROM profiles WHERE id = 'p436-nouid-recreate'"))[0]
                    self.assertEqual((rec_prof["firebase_uid"], rec_prof["is_active"]), ("fb-new-recreated-436", 1))

                    # 10. Expired lease blocks stale worker from updating job state or running external cleanup
                    past_iso = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
                    await db_execute("DELETE FROM profiles WHERE id = 'p436-lease-exp'")
                    await db_execute(
                        """
                        INSERT INTO account_deletion_jobs (
                            op_id, profile_id, firebase_uid, deletion_mode,
                            requires_auth_cleanup, requires_firestore_cleanup,
                            auth_done, firestore_done, status, worker_token,
                            attempts, max_attempts, lease_expires_at, created_at, updated_at
                        ) VALUES ('op-436-lease-exp', 'p436-lease-exp', 'fb-p436-lease-exp', 'delete', 1, 1, 0, 0, 'in_progress', 'wt-expired', 1, 5, ?, ?, ?)
                        """,
                        [past_iso, now_iso, now_iso],
                    )
                    with self.assertRaises(HTTPException) as exc_lease1:
                        await _assert_deletion_lease_active("op-436-lease-exp", "wt-expired")
                    self.assertEqual(exc_lease1.exception.status_code, 409)
                    with self.assertRaises(HTTPException) as exc_lease2:
                        await _persist_deletion_job_state(
                            "op-436-lease-exp", "wt-expired",
                            auth_done=1, firestore_done=1, status="completed",
                            next_retry_at=None, last_error_category=None,
                        )
                    self.assertEqual(exc_lease2.exception.status_code, 409)
                    self.assertTrue(docs_store["fb-p436-lease-exp"]["is_active"])

                    # 11. Scheduler auth, due-only processing, failed job preservation, and Admin exhausted-job inspection
                    await db_execute("DELETE FROM profiles WHERE id IN ('p436-cron-due', 'p436-cron-future', 'p436-cron-fail', 'p436-exhausted')")
                    await db_execute(
                        """
                        INSERT INTO account_deletion_jobs (
                            op_id, profile_id, firebase_uid, deletion_mode,
                            requires_auth_cleanup, requires_firestore_cleanup,
                            auth_done, firestore_done, status, worker_token,
                            attempts, max_attempts, next_retry_at, created_at, updated_at
                        ) VALUES
                        ('op-436-due', 'p436-cron-due', 'fb-p436-cron-due', 'delete', 1, 1, 0, 0, 'pending', NULL, 1, 5, ?, ?, ?),
                        ('op-436-fut', 'p436-cron-future', 'fb-p436-cron-future', 'delete', 1, 1, 0, 0, 'pending', NULL, 1, 5, ?, ?, ?),
                        ('op-436-fail', 'p436-cron-fail', 'fb-p436-cron-fail', 'delete', 1, 1, 0, 0, 'pending', NULL, 1, 5, ?, ?, ?),
                        ('op-436-exh', 'p436-exhausted', 'fb-p436-exhausted', 'delete', 1, 1, 0, 1, 'exhausted', NULL, 5, 5, NULL, ?, ?)
                        """,
                        [past_iso, now_iso, now_iso, fut_iso, now_iso, now_iso, past_iso, now_iso, now_iso, now_iso, now_iso],
                    )
                    # Reject missing / invalid CRON_SECRET
                    self.assertEqual((await ac.post("/api/cron/process-account-deletions")).status_code, 401)
                    self.assertEqual((await ac.post("/api/cron/process-account-deletions", headers={"Authorization": "Bearer wrong"})).status_code, 401)
                    with patch.dict(os.environ, {"CRON_SECRET": ""}, clear=False):
                        self.assertEqual((await ac.post("/api/cron/process-account-deletions", headers={"Authorization": "Bearer test-cron-secret-436"})).status_code, 500)

                    # Valid cron trigger processes only due jobs; future job untouched; failed job stays pending
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs(fail_uids={"fb-p436-cron-fail"})):
                        r_cron = await ac.post("/api/cron/process-account-deletions", headers={"Authorization": "Bearer test-cron-secret-436"})
                        self.assertEqual(r_cron.status_code, 200)
                    self.assertEqual((await db_query("SELECT status FROM account_deletion_jobs WHERE op_id = 'op-436-due'"))[0]["status"], "completed")
                    self.assertEqual((await db_query("SELECT status FROM account_deletion_jobs WHERE op_id = 'op-436-fut'"))[0]["status"], "pending")
                    self.assertEqual((await db_query("SELECT status FROM account_deletion_jobs WHERE op_id = 'op-436-fail'"))[0]["status"], "pending")

                    # Admin inspection surfaces exhausted jobs without worker_token; non-admin gets 403
                    r_list_exh = await ac.get("/api/account-deletions?status=exhausted")
                    self.assertEqual(r_list_exh.status_code, 200)
                    jobs_exh = r_list_exh.json()["jobs"]
                    self.assertTrue(any(j["op_id"] == "op-436-exh" for j in jobs_exh))
                    for j in jobs_exh:
                        self.assertNotIn("worker_token", j)

                    app.dependency_overrides[get_current_user] = lambda: {
                        "uid": "stu-1", "firebase_uid": "fb-stu-1", "email": "stu@kgkite.ac.in", "role": "student"
                    }
                    self.assertEqual((await ac.get("/api/account-deletions?status=exhausted")).status_code, 403)

        asyncio.run(asyncio.wait_for(run_436(), timeout=15.0))

    @patch.dict(os.environ, {"ENV": "production", "CRON_SECRET": "test-cron-secret-437"})
    def test_phase4_37_atomic_rollback_and_cron_routing(self):
        """Phase 4.37: Real SQLite/D1 transaction rollback on logical failures, Vercel/Render cron routing, and overlapping barriers."""
        import asyncio
        import importlib.util
        import sqlite3
        from datetime import datetime, timezone, timedelta
        import httpx
        from fastapi import HTTPException
        import app.main as main_mod
        from app.main import (
            ACCOUNT_SYNC_RETRY_STATE,
            SQLiteD1Client,
            Statement,
            _execute_account_deletion_cleanup,
        )

        async def run_437():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            await db_execute("DELETE FROM account_deletion_jobs")
            for pid, uid in (
                ("p437-cas-ok", "fb-p437-cas-ok"),
                ("p437-cas-fail", "fb-p437-cas-fail"),
                ("p437-job-fail", "fb-p437-job-fail"),
                ("p437-fin-rb", "fb-p437-fin-rb"),
                ("p437-nouid-rb", ""),
                ("p437-conc", "fb-p437-conc"),
                ("p437-cron-due", "fb-p437-cron-due"),
                ("p437-cron-fut", "fb-p437-cron-fut"),
                ("p437-cron-fail", "fb-p437-cron-fail"),
            ):
                await db_execute(
                    "INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES (?, ?, ?, ?, 'student', 1, 'synced')",
                    [pid, uid, f"{pid}@kgkite.ac.in", f"User {pid}"],
                )

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            ts1 = datetime(2026, 3, 3, 0, 0, 1, tzinfo=timezone.utc)
            docs_store = {
                f"fb-{p}": {"id": p, "firebase_uid": f"fb-{p}", "email": f"{p}@kgkite.ac.in", "role": "student", "is_active": True}
                for p in ("p437-cas-ok", "p437-fin-rb", "p437-conc", "p437-cron-due", "p437-cron-fut", "p437-cron-fail")
            }

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            def make_fs(fail_uids=()):
                fs = MagicMock()
                fs.write_option.side_effect = lambda last_update_time=None: ("LAST_UPDATE_OPT", last_update_time)
                def doc_fn(doc_id):
                    doc = MagicMock()
                    def get_fn():
                        snap = MagicMock()
                        snap.exists = doc_id in docs_store
                        snap.to_dict.return_value = dict(docs_store[doc_id]) if doc_id in docs_store else None
                        snap.update_time = ts1 if snap.exists else None
                        return snap
                    def upd_fn(data, option=None):
                        if doc_id in fail_uids:
                            raise RuntimeError("Firestore outage")
                        docs_store[doc_id].update(data)
                    doc.get.side_effect = get_fn
                    doc.update.side_effect = upd_fn
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.ensure_firebase_initialized", return_value=True), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user"), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"):

                    # 1. Profile CAS succeeds and job insertion succeeds
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()):
                        r1 = await ac.delete("/api/profiles/p437-cas-ok")
                        self.assertEqual(r1.status_code, 200)
                        op1 = r1.json()["op_id"]
                    self.assertEqual(await db_query("SELECT id FROM profiles WHERE id = 'p437-cas-ok'"), [])
                    self.assertEqual((await db_query("SELECT status FROM account_deletion_jobs WHERE op_id = ?", [op1]))[0]["status"], "completed")

                    # 2. Profile CAS fails -> no job is created
                    real_batch = main_mod.db_batch
                    shared_conn = SQLiteD1Client().conn
                    async def cas_fail_batch(stmts):
                        if stmts and stmts[0].args and "p437-cas-fail" in stmts[0].args:
                            shared_conn.execute("UPDATE profiles SET auth_sync_status = 'concurrent_other' WHERE id = 'p437-cas-fail'")
                            shared_conn.commit()
                        return await real_batch(stmts)
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.db_batch", side_effect=cas_fail_batch):
                        r2 = await ac.delete("/api/profiles/p437-cas-fail")
                        self.assertEqual(r2.status_code, 409)
                    self.assertEqual(await db_query("SELECT op_id FROM account_deletion_jobs WHERE profile_id = 'p437-cas-fail'"), [])

                    # 3. Job insertion fails / inserts 0 rows -> real SQLite transaction rolls back profile update (no compensating UPDATE)
                    async def job_zero_batch(stmts):
                        if len(stmts) >= 3 and "INSERT INTO account_deletion_jobs" in stmts[1].sql and stmts[0].args and "p437-job-fail" in stmts[0].args:
                            return await real_batch([
                                stmts[0],
                                Statement(stmts[1].sql + " AND 0 = 1", stmts[1].args),
                                stmts[2],
                            ])
                        return await real_batch(stmts)
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.db_batch", side_effect=job_zero_batch):
                        r3 = await ac.delete("/api/profiles/p437-job-fail")
                        self.assertEqual(r3.status_code, 500)
                    p3 = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'p437-job-fail'"))[0]
                    self.assertEqual((p3["is_active"], p3["auth_sync_status"]), (1, "synced"))
                    self.assertEqual(await db_query("SELECT op_id FROM account_deletion_jobs WHERE profile_id = 'p437-job-fail'"), [])

                    # 4. Final profile deletion succeeds inside fin_batch, but job completion fails (worker_token changed) -> profile deletion is ROLLED BACK
                    now_iso = datetime.now(timezone.utc).isoformat()
                    fut_iso = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
                    past_iso = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
                    fin_sync = json.dumps({"op": "disable", "op_id": "op-437-fin", "status": "in_progress"})
                    await db_execute("UPDATE profiles SET is_active = 0, auth_sync_status = ? WHERE id = 'p437-fin-rb'", [fin_sync])
                    await db_execute(
                        """
                        INSERT INTO account_deletion_jobs (
                            op_id, profile_id, firebase_uid, deletion_mode,
                            requires_auth_cleanup, requires_firestore_cleanup,
                            auth_done, firestore_done, status, worker_token,
                            attempts, max_attempts, lease_expires_at, created_at, updated_at
                        ) VALUES ('op-437-fin', 'p437-fin-rb', 'fb-p437-fin-rb', 'delete', 1, 1, 0, 0, 'in_progress', 'wt-fin-orig', 1, 5, ?, ?, ?)
                        """,
                        [fut_iso, now_iso, now_iso],
                    )
                    async def hijack_before_fin_batch(stmts):
                        if stmts and "DELETE FROM profiles" in stmts[0].sql and stmts[0].args and "p437-fin-rb" in stmts[0].args:
                            shared_conn.execute("UPDATE account_deletion_jobs SET worker_token = 'wt-fin-newer' WHERE op_id = 'op-437-fin'")
                            shared_conn.commit()
                        return await real_batch(stmts)
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.db_batch", side_effect=hijack_before_fin_batch):
                        with self.assertRaises(HTTPException) as exc_fin:
                            await _execute_account_deletion_cleanup("op-437-fin", "wt-fin-orig")
                        self.assertEqual(exc_fin.exception.status_code, 409)
                    # Profile deletion MUST have been rolled back by the transaction!
                    self.assertEqual(len(await db_query("SELECT id FROM profiles WHERE id = 'p437-fin-rb'")), 1)
                    self.assertEqual((await db_query("SELECT status, worker_token FROM account_deletion_jobs WHERE op_id = 'op-437-fin'"))[0]["status"], "in_progress")

                    # 5. No-UID profile deletion loses its lease inside batch_no_uid_del -> neither profile nor job is finalized
                    nouid_sync = json.dumps({"op": "disable", "op_id": "op-437-nouid", "status": "in_progress"})
                    await db_execute("UPDATE profiles SET is_active = 0, auth_sync_status = ? WHERE id = 'p437-nouid-rb'", [nouid_sync])
                    await db_execute(
                        """
                        INSERT INTO account_deletion_jobs (
                            op_id, profile_id, firebase_uid, deletion_mode,
                            requires_auth_cleanup, requires_firestore_cleanup,
                            auth_done, firestore_done, status, worker_token,
                            attempts, max_attempts, lease_expires_at, created_at, updated_at
                        ) VALUES ('op-437-nouid', 'p437-nouid-rb', '', 'delete', 0, 0, 1, 1, 'in_progress', 'wt-nouid-orig', 1, 5, ?, ?, ?)
                        """,
                        [fut_iso, now_iso, now_iso],
                    )
                    async def expire_before_nouid_batch(stmts):
                        if stmts and "DELETE FROM profiles" in stmts[0].sql and stmts[0].args and "p437-nouid-rb" in stmts[0].args:
                            shared_conn.execute("UPDATE account_deletion_jobs SET lease_expires_at = ? WHERE op_id = 'op-437-nouid'", [past_iso])
                            shared_conn.commit()
                        return await real_batch(stmts)
                    with patch("app.main.db_batch", side_effect=expire_before_nouid_batch):
                        with self.assertRaises(HTTPException) as exc_nouid:
                            await _execute_account_deletion_cleanup("op-437-nouid", "wt-nouid-orig")
                        self.assertEqual(exc_nouid.exception.status_code, 409)
                    self.assertEqual(len(await db_query("SELECT id FROM profiles WHERE id = 'p437-nouid-rb'")), 1)
                    self.assertEqual((await db_query("SELECT status FROM account_deletion_jobs WHERE op_id = 'op-437-nouid'"))[0]["status"], "in_progress")

                    # 6. Concurrent deletion attempts with barrier cannot leave an inactive profile without a durable recovery record
                    b1_enter = asyncio.Event()
                    b2_done = asyncio.Event()
                    b_cnt = {"n": 0}
                    async def barrier_conc_batch(stmts):
                        if stmts and stmts[0].args and "p437-conc" in stmts[0].args:
                            b_cnt["n"] += 1
                            if b_cnt["n"] == 1:
                                b1_enter.set()
                                await b2_done.wait()
                            else:
                                r = await real_batch(stmts)
                                b2_done.set()
                                return r
                        return await real_batch(stmts)
                    with patch("app.main._get_firestore_client", side_effect=lambda: make_fs()), \
                         patch("app.main.db_batch", side_effect=barrier_conc_batch):
                        t1 = asyncio.create_task(ac.delete("/api/profiles/p437-conc"))
                        await b1_enter.wait()
                        r_b2 = await ac.delete("/api/profiles/p437-conc")
                        r_b1 = await t1
                    self.assertEqual(sorted([r_b1.status_code, r_b2.status_code]), [200, 409])
                    self.assertEqual(len(await db_query("SELECT op_id FROM account_deletion_jobs WHERE profile_id = 'p437-conc' AND status = 'completed'")), 1)

                    # 7. Vercel/Render routing & scheduled worker verification (via api/index.py ASGI app + vercel.json + render.yaml)
                    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
                    with open(os.path.join(repo_root, "vercel.json"), "r", encoding="utf-8") as vf:
                        vj = json.load(vf)
                    self.assertTrue(any(c.get("path") == "/api/cron/process-account-deletions" for c in vj.get("crons", [])))
                    self.assertTrue(any(r.get("source") == "/api/:path*" and "onrender.com/api/:path*" in r.get("destination", "") for r in vj.get("rewrites", [])))
                    with open(os.path.join(repo_root, "render.yaml"), "r", encoding="utf-8") as rf:
                        self.assertIn("CRON_SECRET", rf.read())

                    spec = importlib.util.spec_from_file_location("vercel_api_index", os.path.join(repo_root, "api", "index.py"))
                    api_idx_mod = importlib.util.module_from_spec(spec)
                    spec.loader.exec_module(api_idx_mod)
                    vercel_transport = httpx.ASGITransport(app=api_idx_mod.app)

                    await db_execute("DELETE FROM profiles WHERE id IN ('p437-cron-due', 'p437-cron-fut', 'p437-cron-fail')")
                    await db_execute(
                        """
                        INSERT INTO account_deletion_jobs (
                            op_id, profile_id, firebase_uid, deletion_mode,
                            requires_auth_cleanup, requires_firestore_cleanup,
                            auth_done, firestore_done, status, worker_token,
                            attempts, max_attempts, next_retry_at, created_at, updated_at
                        ) VALUES
                        ('op-437-due', 'p437-cron-due', 'fb-p437-cron-due', 'delete', 1, 1, 0, 0, 'pending', NULL, 1, 5, ?, ?, ?),
                        ('op-437-fut', 'p437-cron-fut', 'fb-p437-cron-fut', 'delete', 1, 1, 0, 0, 'pending', NULL, 1, 5, ?, ?, ?),
                        ('op-437-fail', 'p437-cron-fail', 'fb-p437-cron-fail', 'delete', 1, 1, 0, 0, 'pending', NULL, 1, 5, ?, ?, ?)
                        """,
                        [past_iso, now_iso, now_iso, fut_iso, now_iso, now_iso, past_iso, now_iso, now_iso],
                    )

                    async with httpx.AsyncClient(transport=vercel_transport, base_url="http://vercel-test") as vac:
                        # Vercel Cron uses GET: must not return 404; rejects missing/wrong CRON_SECRET
                        r_unauth_get = await vac.get("/api/cron/process-account-deletions")
                        self.assertEqual(r_unauth_get.status_code, 401)
                        r_bad_post = await vac.post("/api/cron/process-account-deletions", headers={"Authorization": "Bearer bad"})
                        self.assertEqual(r_bad_post.status_code, 401)

                        # Overlapping cron invocations with barrier cannot claim the same due job twice
                        cron_enter = asyncio.Event()
                        cron_release = asyncio.Event()
                        orig_get_fs = main_mod._get_firestore_client
                        def barrier_fs():
                            cron_enter.set()
                            return make_fs(fail_uids={"fb-p437-cron-fail"})
                        with patch("app.main._get_firestore_client", side_effect=barrier_fs):
                            t_cron1 = asyncio.create_task(vac.get("/api/cron/process-account-deletions", headers={"Authorization": "Bearer test-cron-secret-437"}))
                            await cron_enter.wait()
                            r_cron2 = await vac.get("/api/cron/process-account-deletions", headers={"Authorization": "Bearer test-cron-secret-437"})
                            r_cron1 = await t_cron1
                        self.assertEqual(r_cron1.status_code, 200)
                        self.assertEqual(r_cron2.status_code, 200)
                    self.assertEqual((await db_query("SELECT status FROM account_deletion_jobs WHERE op_id = 'op-437-due'"))[0]["status"], "completed")
                    self.assertEqual((await db_query("SELECT status FROM account_deletion_jobs WHERE op_id = 'op-437-fut'"))[0]["status"], "pending")
                    self.assertEqual((await db_query("SELECT status FROM account_deletion_jobs WHERE op_id = 'op-437-fail'"))[0]["status"], "pending")

        asyncio.run(asyncio.wait_for(run_437(), timeout=15.0))

    @patch.dict(os.environ, {"ENV": "production", "CRON_SECRET": "test-cron-secret-final"})
    def test_final_audit_cron_reminders_and_ocr_magic_validation(self):
        """Final Audit: /api/cron/check-reminders supports GET+POST with CRON_SECRET, and purchase OCR rejects non-PDF/non-image magic bytes."""
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
        }
        app.dependency_overrides[require_admin] = lambda: {
            "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
        }

        # 1. Vercel Cron uses GET: /api/cron/check-reminders must accept GET with valid CRON_SECRET and reject invalid
        r_bad = self.client.get("/api/cron/check-reminders", headers={"Authorization": "Bearer wrong"})
        self.assertEqual(r_bad.status_code, 401)
        r_ok = self.client.get("/api/cron/check-reminders", headers={"Authorization": "Bearer test-cron-secret-final"})
        self.assertEqual(r_ok.status_code, 200)

        # 2. Purchase OCR rejects spoofed .pdf / .png filenames with HTML or executable magic bytes
        r_html_spoof = self.client.post(
            "/api/purchases/import/preview",
            files={"file": ("invoice.pdf", b"<html><script>alert(1)</script></html>", "application/pdf")},
        )
        self.assertEqual(r_html_spoof.status_code, 400)

        r_exe_spoof = self.client.post(
            "/api/purchases/import/preview",
            files={"file": ("scan.png", b"MZ\x90\x00\x03\x00\x00\x00", "image/png")},
        )
        self.assertEqual(r_exe_spoof.status_code, 400)

        r_empty = self.client.post(
            "/api/purchases/import/preview",
            files={"file": ("empty.pdf", b"", "application/pdf")},
        )
        self.assertEqual(r_empty.status_code, 400)

    def test_phase4_39_startup_schema_compatibility_and_no_ddl(self):
        """Phase 4.39: FastAPI lifespan contains zero DDL and verify_schema_compatibility fails closed when schema/ledger is incomplete."""
        import asyncio
        import inspect
        import sqlite3
        import tempfile
        from migrations.migrate import apply_d1_migrations
        from app.main import SQLiteD1Client, Statement, ResultSet, lifespan, verify_schema_compatibility

        # 1. Static check: lifespan must not contain CREATE TABLE or CREATE INDEX
        lifespan_src = inspect.getsource(lifespan)
        self.assertNotIn("CREATE TABLE", lifespan_src)
        self.assertNotIn("CREATE INDEX", lifespan_src)
        self.assertNotIn("CREATE UNIQUE INDEX", lifespan_src)

        with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tf:
            tmp_db = tf.name

        try:
            # Seed base tables matching SQLiteD1Client, then apply migrations 001, 003, 004 via D1 migrator
            c = sqlite3.connect(tmp_db)
            c.executescript(
                """
                CREATE TABLE profiles (id VARCHAR(255) PRIMARY KEY, firebase_uid VARCHAR(255), email VARCHAR(255), is_active INTEGER DEFAULT 1);
                CREATE TABLE components (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE requests (id VARCHAR(255) PRIMARY KEY, student_id VARCHAR(255), status VARCHAR(255));
                CREATE TABLE purchase_orders (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE notifications (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE reminder_logs (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE audit_logs (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE otp_verifications (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE suppliers (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE purchase_invoices (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE purchase_invoice_items (id VARCHAR(255) PRIMARY KEY);
                """
            )
            c.commit()
            c.close()

            conn = sqlite3.connect(tmp_db)
            conn.row_factory = sqlite3.Row

            class TempD1Adapter:
                database_id = "ecf93e46-708d-44ca-885f-ffc169f0fce5"
                async def execute(self, sql, args=None):
                    return (await self.batch([Statement(sql, args or [])]))[0]
                async def batch(self, stmts):
                    cur = conn.cursor()
                    out = []
                    try:
                        cur.execute("BEGIN IMMEDIATE")
                        for s in stmts:
                            cur.execute(s.sql, s.args or [])
                            if cur.description is not None:
                                rows = cur.fetchall()
                                cols = list(rows[0].keys()) if rows else []
                                out.append(ResultSet(cols, [list(r) for r in rows], 0))
                            else:
                                out.append(ResultSet([], [], cur.rowcount))
                        conn.commit()
                        return out
                    except Exception:
                        conn.rollback()
                        raise
                    finally:
                        cur.close()

            adapter = TempD1Adapter()
            async def temp_db_query(sql, params=None):
                r = await adapter.execute(sql, params or [])
                return [dict(zip(r.columns, row)) for row in r.rows]

            async def run_439_schema():
                await apply_d1_migrations(adapter, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5", dry_run=False)
                with patch("app.main.db_query", side_effect=temp_db_query):
                    # 2. Properly migrated DB passes read-only compatibility check
                    res = await verify_schema_compatibility()
                    self.assertTrue(res["compatible"])
                    self.assertIn("004_add_account_deletion_recovery", res["migrations"])

                    # 3. Missing migration ledger entry causes verify_schema_compatibility to fail closed without creating/repairing
                    conn.execute("DELETE FROM schema_migrations WHERE version = '004_add_account_deletion_recovery'")
                    conn.commit()
                    with self.assertRaises(RuntimeError) as exc_mig:
                        await verify_schema_compatibility()
                    self.assertIn("schema_migrations", str(exc_mig.exception))
                    self.assertNotIn("SELECT", str(exc_mig.exception))

            asyncio.run(run_439_schema())
            conn.close()
        finally:
            if os.path.exists(tmp_db):
                os.remove(tmp_db)

    def test_phase4_40_startup_schema_compatibility_read_only_and_strict(self):
        """Phase 4.40: verify_schema_compatibility enforces 002 ledger, zero NULL/empty/duplicate tokens, index definitions, and performs zero writes."""
        import asyncio
        import sqlite3
        import tempfile
        from app.main import Statement, ResultSet, verify_schema_compatibility
        from migrations.migrate import apply_d1_migrations

        fd, tmp_db = tempfile.mkstemp(suffix=".db")
        os.close(fd)
        try:
            c = sqlite3.connect(tmp_db)
            c.executescript(
                """
                CREATE TABLE profiles (id VARCHAR(255) PRIMARY KEY, firebase_uid VARCHAR(255), email VARCHAR(255), is_active INTEGER DEFAULT 1);
                CREATE TABLE components (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE requests (id VARCHAR(255) PRIMARY KEY, student_id VARCHAR(255), status VARCHAR(50));
                CREATE TABLE purchase_orders (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE notifications (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE reminder_logs (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE audit_logs (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE otp_verifications (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE suppliers (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE purchase_invoices (id VARCHAR(255) PRIMARY KEY);
                CREATE TABLE purchase_invoice_items (id VARCHAR(255) PRIMARY KEY);
                INSERT INTO requests (id, student_id, status) VALUES ('req-1', 'stu-1', 'pending');
                """
            )
            c.commit()
            c.close()

            conn = sqlite3.connect(tmp_db)
            conn.row_factory = sqlite3.Row
            seen_queries = []

            class TempD1Adapter:
                database_id = "ecf93e46-708d-44ca-885f-ffc169f0fce5"
                async def execute(self, sql, args=None):
                    return (await self.batch([Statement(sql, args or [])]))[0]
                async def batch(self, stmts):
                    cur = conn.cursor()
                    out = []
                    try:
                        cur.execute("BEGIN IMMEDIATE")
                        for s in stmts:
                            cur.execute(s.sql, s.args or [])
                            if cur.description is not None:
                                rows = cur.fetchall()
                                cols = list(rows[0].keys()) if rows else []
                                out.append(ResultSet(cols, [list(r) for r in rows], 0))
                            else:
                                out.append(ResultSet([], [], cur.rowcount))
                        conn.commit()
                        return out
                    except Exception:
                        conn.rollback()
                        raise
                    finally:
                        cur.close()

            adapter = TempD1Adapter()
            async def temp_db_query(sql, params=None):
                seen_queries.append(sql.strip())
                r = await adapter.execute(sql, params or [])
                return [dict(zip(r.columns, row)) for row in r.rows]

            async def run_440_checks():
                await apply_d1_migrations(adapter, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5", dry_run=False)
                with patch("app.main.db_query", side_effect=temp_db_query):
                    res = await verify_schema_compatibility()
                    self.assertTrue(res["compatible"])
                    self.assertIn("002_backfill_request_verification_tokens_d1", res["migrations"])
                    # Strictly read-only: only SELECT and PRAGMA queries
                    self.assertTrue(all(q.upper().startswith(("SELECT", "PRAGMA")) for q in seen_queries))

                    # Missing 002 ledger entry fails
                    conn.execute("DELETE FROM schema_migrations WHERE version = '002_backfill_request_verification_tokens_d1'")
                    conn.commit()
                    with self.assertRaises(RuntimeError):
                        await verify_schema_compatibility()
                    conn.execute("INSERT INTO schema_migrations VALUES ('002_backfill_request_verification_tokens_d1', '2026-01-01')")
                    conn.commit()

                    # Unbackfilled empty token fails
                    conn.execute("UPDATE requests SET verification_token = '' WHERE id = 'req-1'")
                    conn.commit()
                    with self.assertRaises(RuntimeError):
                        await verify_schema_compatibility()
                    conn.execute("UPDATE requests SET verification_token = 'tok-fixed-1' WHERE id = 'req-1'")
                    conn.commit()

                    # Wrong index definition (non-unique) fails
                    conn.execute("DROP INDEX idx_requests_verification_token_unique")
                    conn.execute("CREATE INDEX idx_requests_verification_token_unique ON requests(verification_token)")
                    conn.commit()
                    with self.assertRaises(RuntimeError):
                        await verify_schema_compatibility()

            asyncio.run(run_440_checks())
            conn.close()
        finally:
            if os.path.exists(tmp_db):
                os.remove(tmp_db)

    def test_phase4_41_test_fixture_does_not_seed_migration_ledger(self):
        """Phase 4.41: SQLiteD1Client test fixture setup must not seed fake schema_migrations ledger entries."""
        import sqlite3
        from app.main import SQLiteD1Client

        conn = sqlite3.connect(":memory:")
        try:
            cur = conn.cursor()
            cur.executescript(
                """
                CREATE TABLE requests (id VARCHAR(255) PRIMARY KEY, verification_token VARCHAR(255), request_code VARCHAR(255));
                CREATE TABLE profiles (id VARCHAR(255) PRIMARY KEY, auth_sync_status VARCHAR(64));
                """
            )
            SQLiteD1Client.init_test_fixture_schema(cur)
            conn.commit()
            has_ledger = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'"
            ).fetchone()
            self.assertIsNone(has_ledger)
        finally:
            conn.close()

    def test_security_audit_upload_magic_bytes_size_limit_brevo_and_cors(self):
        """Full Security Audit: verify upload magic-byte validation, bounded size limits, Brevo CRLF/log sanitization, and CORS allowlist."""
        import asyncio
        from app.services.email_service import _sanitize_email_subject, send_brevo_email

        # 1. Request body size limit middleware rejects oversized Content-Length (>2MB on non-import API)
        res_big = self.client.post(
            "/api/auth/otp",
            json={"email": "student@kgkite.ac.in"},
            headers={"Content-Length": str(3 * 1024 * 1024)},
        )
        self.assertEqual(res_big.status_code, 413)

        # 2. Admin OCR upload rejects spoofed/invalid file types and magic bytes
        self.mock_user["role"] = "admin"
        app.dependency_overrides[get_current_user] = lambda: self.mock_user

        res_bad_ext = self.client.post(
            "/api/imports/purchase/ocr",
            files={"file": ("malware.exe", b"MZ\x90\x00", "application/octet-stream")},
        )
        self.assertEqual(res_bad_ext.status_code, 400)

        res_spoof_png = self.client.post(
            "/api/imports/purchase/ocr",
            files={"file": ("evil.png", b"<svg onload=alert(1)>", "image/png")},
        )
        self.assertEqual(res_spoof_png.status_code, 400)

        # 3. Component analyze rejects spoofed .xlsx without ZIP magic bytes
        res_spoof_xlsx = self.client.post(
            "/api/imports/components/analyze",
            files={"file": ("fake.xlsx", b"not-a-zip-file", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
        )
        self.assertEqual(res_spoof_xlsx.status_code, 400)

        # 4. Brevo subject CRLF stripping and safe logging
        self.assertEqual(_sanitize_email_subject("Hello\r\nBcc: evil@attacker.com"), "Hello  Bcc: evil@attacker.com")

        # 5. CORS middleware never permits wildcard origin with credentials
        cors_mw = next((m for m in app.user_middleware if "CORSMiddleware" in str(m.cls)), None)
        self.assertIsNotNone(cors_mw)
        self.assertNotIn("*", cors_mw.kwargs.get("allow_origins", []))
        self.assertNotIn("*", cors_mw.kwargs.get("allow_methods", []))
        self.assertNotIn("*", cors_mw.kwargs.get("allow_headers", []))

    def test_profiles_sync_flow_and_privilege_escalation(self):
        # 1. Unauthenticated caller returns 401
        app.dependency_overrides.clear()
        res_unauth = self.client.post("/api/profiles/sync", json={"full_name": "Ghost"})
        self.assertEqual(res_unauth.status_code, 401)

        # 2. Student user syncing profile with full fields
        self.mock_user["uid"] = "usr-sync-1"
        self.mock_user["id"] = "usr-sync-1"
        self.mock_user["email"] = "syncstudent@kgkite.ac.in"
        self.mock_user["email_verified"] = True
        self.mock_user["role"] = "student"
        app.dependency_overrides[get_current_user] = lambda: self.mock_user

        sync_payload = {
            "id": "usr-sync-1",
            "firebase_uid": "usr-sync-1",
            "email": "syncstudent@kgkite.ac.in",
            "full_name": "Synchronized Student",
            "department": "ECE",
            "phone": "+91 99887 76655",
            "register_number": "711721104001",
            "roll_number": "21EC001",
            "institution": "KGiSL",
            "year_of_study": "III",
            "role": "admin"  # Attempted privilege escalation!
        }

        res = self.client.post("/api/profiles/sync", json=sync_payload)
        self.assertEqual(res.status_code, 200)
        profile = res.json()

        # Verify profile was returned properly
        self.assertEqual(profile["id"], "usr-sync-1")
        self.assertEqual(profile["full_name"], "Synchronized Student")
        self.assertEqual(profile["department"], "ECE")
        self.assertEqual(profile["phone"], "+91 99887 76655")
        self.assertEqual(profile["register_number"], "711721104001")
        # Privilege escalation must be stopped: role remains student
        self.assertEqual(profile["role"], "student")

        # 3. Update existing profile with new details
        update_payload = {
            "id": "usr-sync-1",
            "full_name": "Updated Synchronized Student",
            "phone": "+91 99887 76656",
            "role": "faculty"  # Again attempt privilege escalation
        }
        res_update = self.client.post("/api/profiles/sync", json=update_payload)
        self.assertEqual(res_update.status_code, 200)
        updated_profile = res_update.json()
        self.assertEqual(updated_profile["full_name"], "Updated Synchronized Student")
        self.assertEqual(updated_profile["phone"], "+91 99887 76656")
        self.assertEqual(updated_profile["role"], "student")

    # =========================================================================
    # PHASE 2: AUTHENTICATION & DATA PROTECTION ACCEPTANCE TESTS
    # =========================================================================

    def test_phase2_student_profile_isolation_read_and_update(self):
        """1 & 2. Student A cannot read or update Student B's profile; Faculty cannot manage users."""
        import asyncio
        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('stu-a', 'fb-a', 'stua@kgkite.ac.in', 'Student A', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('stu-b', 'fb-b', 'stub@kgkite.ac.in', 'Student B', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('fac-1', 'fb-fac', 'fac1@kgkite.ac.in', 'Faculty 1', 'faculty', 1)")
        asyncio.run(seed())

        # Student A reading Student B -> 403
        app.dependency_overrides[get_current_user] = lambda: {"uid": "stu-a", "firebase_uid": "fb-a", "email": "stua@kgkite.ac.in", "role": "student"}
        res_read = self.client.get("/api/profiles/stu-b")
        self.assertEqual(res_read.status_code, 403)

        # Student A updating Student B -> 403
        res_upd = self.client.put("/api/profiles/stu-b", json={"full_name": "Hacked"})
        self.assertEqual(res_upd.status_code, 403)

        # Student A cannot deactivate own account -> 403
        res_deact = self.client.put("/api/profiles/stu-a", json={"is_active": False})
        self.assertEqual(res_deact.status_code, 403)

        # Faculty cannot update or delete another user's profile -> 403
        app.dependency_overrides[get_current_user] = lambda: {"uid": "fac-1", "firebase_uid": "fb-fac", "email": "fac1@kgkite.ac.in", "role": "faculty"}
        res_fac_upd = self.client.put("/api/profiles/stu-b", json={"role": "faculty"})
        self.assertEqual(res_fac_upd.status_code, 403)
        res_fac_del = self.client.delete("/api/profiles/stu-b")
        self.assertEqual(res_fac_del.status_code, 403)

    def test_phase2_mismatched_firebase_uid_rejected_on_sync(self):
        """5. Mismatched Firebase UID and profile ID are rejected on /api/profiles/sync."""
        import asyncio
        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('stu-victim', 'fb-victim', 'victim@kgkite.ac.in', 'Victim', 'student', 1)")
        asyncio.run(seed())

        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "fb-attacker",
            "firebase_uid": "fb-attacker",
            "email": "attacker@kgkite.ac.in",
            "role": "student",
            "is_unregistered": True,
        }

        # Attacker passes victim's firebase_uid
        res1 = self.client.post("/api/profiles/sync", json={"id": "stu-victim", "firebase_uid": "fb-victim", "full_name": "Pwned"})
        self.assertEqual(res1.status_code, 403)

        # Attacker passes victim's profile id with attacker's firebase_uid
        res2 = self.client.post("/api/profiles/sync", json={"id": "stu-victim", "firebase_uid": "fb-attacker", "full_name": "Pwned"})
        self.assertEqual(res2.status_code, 403)

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase2_auth_fail_closed_invalid_revoked_deactivated_and_d1_error(self):
        """6, 7, 8, 9, 10, 11. Invalid/revoked tokens, deactivated accounts, missing profiles, and D1 errors fail closed."""
        import asyncio
        from firebase_admin import auth as fb_auth
        app.dependency_overrides.clear()

        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('prof-active', 'fb-active', 'active@kgkite.ac.in', 'Active User', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('prof-disabled', 'fb-disabled', 'disabled@kgkite.ac.in', 'Disabled User', 'student', 0)")
        asyncio.run(seed())

        # Invalid Firebase token -> 401
        with patch("firebase_admin.auth.verify_id_token", side_effect=fb_auth.InvalidIdTokenError("bad token")):
            res_inv = self.client.get("/api/profiles", headers={"Authorization": "Bearer header.payload.sig"})
            self.assertEqual(res_inv.status_code, 401)

        # Revoked Firebase token -> 401
        with patch("firebase_admin.auth.verify_id_token", side_effect=fb_auth.RevokedIdTokenError("revoked")):
            res_rev = self.client.get("/api/profiles", headers={"Authorization": "Bearer header.payload.sig"})
            self.assertEqual(res_rev.status_code, 401)

        # Deactivated D1 account -> 403
        with patch("firebase_admin.auth.verify_id_token", return_value={"uid": "fb-disabled", "email": "disabled@kgkite.ac.in", "name": "Disabled"}):
            res_deact = self.client.get("/api/profiles", headers={"Authorization": "Bearer header.payload.sig"})
            self.assertEqual(res_deact.status_code, 403)

        # Missing/deleted D1 profile -> 403 (must NOT auto-create a student profile)
        with patch("firebase_admin.auth.verify_id_token", return_value={"uid": "fb-deleted", "email": "deleted@kgkite.ac.in", "name": "Deleted"}):
            res_del = self.client.get("/api/profiles", headers={"Authorization": "Bearer header.payload.sig"})
            self.assertEqual(res_del.status_code, 403)

        # D1 database error -> 503 (never return default Student identity)
        with patch("firebase_admin.auth.verify_id_token", return_value={"uid": "fb-active", "email": "active@kgkite.ac.in", "name": "Active"}), \
             patch("app.main.db_query", side_effect=RuntimeError("D1 outage")):
            res_d1 = self.client.get("/api/profiles", headers={"Authorization": "Bearer header.payload.sig"})
            self.assertEqual(res_d1.status_code, 503)

    def test_phase2_account_deletion_checks_outstanding_requests_and_revokes_firebase(self):
        """3 & 15. Admin account deletion checks pending/overdue/return_requested, deactivates D1, disables & revokes Firebase, preserves history."""
        import asyncio
        async def seed():
            await db_execute("INSERT INTO components (id, sku, name, total_stock, available_stock) VALUES ('comp-del', 'SKU-DEL', 'Sensor', 5, 5)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('stu-pending', 'fb-pend', 'pend@kgkite.ac.in', 'Pending Stu', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('stu-hist', 'fb-hist', 'hist@kgkite.ac.in', 'Hist Stu', 'student', 1)")
            await db_execute("INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES ('req-pend', 'stu-pending', 'comp-del', 1, 'pending', '2026-08-22T00:00:00Z')")
            await db_execute("INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES ('req-ret', 'stu-hist', 'comp-del', 1, 'returned', '2026-08-22T00:00:00Z')")
        asyncio.run(seed())

        app.dependency_overrides[get_current_user] = lambda: {"uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"}

        # Pending request blocks deletion -> 400
        res_pend = self.client.delete("/api/profiles/stu-pending")
        self.assertEqual(res_pend.status_code, 400)

        # Returned historical request allows deactivation + Firebase disable/revoke while preserving history
        mock_fb_user = MagicMock()
        mock_fb_user.uid = "fb-hist"
        mock_fs_hist = MagicMock()
        mock_snap_hist = MagicMock()
        mock_snap_hist.exists = True
        mock_snap_hist.to_dict.return_value = {"id": "stu-hist", "firebase_uid": "fb-hist", "role": "student", "is_active": True}
        mock_fs_hist.collection.return_value.document.return_value.get.return_value = mock_snap_hist
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user") as mock_upd, \
             patch("app.main.firebase_auth.revoke_refresh_tokens") as mock_rev, \
             patch("app.main._get_firestore_client", return_value=mock_fs_hist):
            res_ok = self.client.delete("/api/profiles/stu-hist")
            self.assertEqual(res_ok.status_code, 200)
            mock_upd.assert_called_once_with("fb-hist", disabled=True)
            mock_rev.assert_called_once_with("fb-hist")

        async def verify_db():
            prof = await db_query("SELECT is_active FROM profiles WHERE id = 'stu-hist'")
            req = await db_query("SELECT id FROM requests WHERE id = 'req-ret'")
            return prof, req
        prof_rows, req_rows = asyncio.run(verify_db())
        self.assertEqual(prof_rows[0]["is_active"], 0)
        self.assertEqual(len(req_rows), 1)

    def test_phase2_admin_sql_validation_blocks_dangerous_queries(self):
        """13. /api/query is removed completely so no SQL queries are accepted even from Admins."""
        app.dependency_overrides[get_current_user] = lambda: {"uid": "usr-admin-1", "role": "admin"}

        for sql in [
            "DROP TABLE profiles",
            "SELECT * FROM sqlite_master",
            "SELECT p.id FROM profiles p, requests r WHERE p.id = r.student_id",
        ]:
            res = self.client.post("/api/query", json={"sql": sql, "args": []})
            self.assertIn(res.status_code, (404, 405))

    def test_phase2_profile_takeover_and_empty_or_conflicting_uid_rejected(self):
        """Non-admin cannot claim a profile with missing ownership info via client-supplied id; empty UID links only on exact email."""
        import asyncio
        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('unowned-id', NULL, NULL, 'Unowned Profile', 'admin', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('email-only-id', '', 'match@kgkite.ac.in', 'Precreated Student', 'student', 1)")
        asyncio.run(seed())

        # Attacker attempts to claim 'unowned-id' by passing id='unowned-id' -> 403
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "fb-attacker",
            "firebase_uid": "fb-attacker",
            "email": "attacker@kgkite.ac.in",
            "role": "student",
            "is_unregistered": True,
        }
        res_takeover = self.client.post("/api/profiles/sync", json={"id": "unowned-id", "full_name": "Pwned"})
        self.assertEqual(res_takeover.status_code, 403)

        # Legitimate user with matching verified email and empty firebase_uid links cleanly
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "fb-match",
            "firebase_uid": "fb-match",
            "email": "match@kgkite.ac.in",
            "email_verified": True,
            "role": "student",
            "is_unregistered": True,
        }
        with patch("app.main._get_firestore_client", return_value=MagicMock()):
            res_link = self.client.post("/api/profiles/sync", json={"full_name": "Precreated Student"})
        self.assertEqual(res_link.status_code, 200)
        self.assertEqual(res_link.json()["id"], "email-only-id")
        self.assertEqual(res_link.json()["firebase_uid"], "fb-match")

    def test_phase2_ambiguous_profile_lookup_rejected(self):
        """Ambiguous profile mappings (duplicate firebase_uid or id/firebase_uid collision) return 409."""
        import asyncio
        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('dup-1', 'fb-dup', 'd1@kgkite.ac.in', 'Dup 1', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('dup-2', 'fb-dup', 'd2@kgkite.ac.in', 'Dup 2', 'student', 1)")
        asyncio.run(seed())

        app.dependency_overrides[get_current_user] = lambda: {"uid": "usr-admin-1", "role": "admin"}
        res_get = self.client.get("/api/profiles/fb-dup")
        self.assertEqual(res_get.status_code, 409)
        res_put = self.client.put("/api/profiles/fb-dup", json={"full_name": "X"})
        self.assertEqual(res_put.status_code, 409)
        res_del = self.client.delete("/api/profiles/fb-dup")
        self.assertEqual(res_del.status_code, 409)

        # Ambiguous mapping in get_current_user also fails with 409
        app.dependency_overrides.clear()
        with patch("firebase_admin.auth.verify_id_token", return_value={"uid": "fb-dup", "email": "d1@kgkite.ac.in", "name": "Dup"}):
            res_auth = self.client.get("/api/profiles", headers={"Authorization": "Bearer header.payload.sig"})
            self.assertEqual(res_auth.status_code, 409)

    def test_phase2_firebase_deactivation_failure_preserves_safe_inactive_state(self):
        """Missing Firebase Admin init, user-not-found, or partial Firebase failure preserves D1 is_active=0 and allows safe retry."""
        import asyncio
        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('stu-fb-fail', 'fb-fail-uid', 'fbfail@kgkite.ac.in', 'FB Fail', 'student', 1)")
        asyncio.run(seed())

        app.dependency_overrides[get_current_user] = lambda: {"uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"}

        # 1. Missing Firebase Admin initialization -> 503 and D1 is immediately deactivated (is_active == 0)
        with patch("app.main.ensure_firebase_initialized", return_value=False), \
             patch("app.main.firebase_admin._apps", {}):
            res_no_init = self.client.delete("/api/profiles/stu-fb-fail")
            self.assertEqual(res_no_init.status_code, 503)

        # 2. Firebase disable succeeds, but revoke_refresh_tokens fails -> 502 and D1 MUST stay inactive (is_active == 0)
        mock_fb_user = MagicMock()
        mock_fb_user.uid = "fb-fail-uid"
        mock_fs_fail_uid = MagicMock()
        mock_snap_fail_uid = MagicMock()
        mock_snap_fail_uid.exists = True
        mock_snap_fail_uid.to_dict.return_value = {"id": "stu-fb-fail", "firebase_uid": "fb-fail-uid", "role": "student", "is_active": True}
        mock_fs_fail_uid.collection.return_value.document.return_value.get.return_value = mock_snap_fail_uid
        with patch("app.main.ensure_firebase_initialized", return_value=True), \
             patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user") as mock_upd, \
             patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=RuntimeError("Revoke failed")), \
             patch("app.main._get_firestore_client", return_value=mock_fs_fail_uid):
            res_partial = self.client.put("/api/profiles/stu-fb-fail", json={"is_active": False})
            self.assertEqual(res_partial.status_code, 502)
            mock_upd.assert_called_once_with("fb-fail-uid", disabled=True)

        async def check_active():
            return await db_query("SELECT is_active FROM profiles WHERE id = 'stu-fb-fail'")
        rows = asyncio.run(check_active())
        self.assertEqual(rows[0]["is_active"], 0)

        # 3. Repeated deactivation / deletion retry succeeds once Firebase recovers
        with patch("app.main.ensure_firebase_initialized", return_value=True), \
             patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user") as mock_upd2, \
             patch("app.main.firebase_auth.revoke_refresh_tokens") as mock_rev2, \
             patch("app.main._get_firestore_client", return_value=mock_fs_fail_uid):
            res_retry = self.client.put("/api/profiles/stu-fb-fail", json={"is_active": False})
            self.assertEqual(res_retry.status_code, 200)
            mock_upd2.assert_called_once_with("fb-fail-uid", disabled=True)
            mock_rev2.assert_called_once_with("fb-fail-uid")

        # 4. Firebase user not found -> PUT deactivation returns 404 (safe inactive in D1), duplicate DELETE while pending returns 409
        with patch("app.main.ensure_firebase_initialized", return_value=True), \
             patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", side_effect=Exception("user_not_found")), \
             patch("app.main.firebase_auth.get_user_by_email", side_effect=Exception("user_not_found")), \
             patch("app.main._get_firestore_client", return_value=mock_fs_fail_uid):
            res_put_nf = self.client.put("/api/profiles/stu-fb-fail", json={"is_active": False})
            self.assertEqual(res_put_nf.status_code, 404)
            res_dup_del = self.client.delete("/api/profiles/stu-fb-fail")
            self.assertEqual(res_dup_del.status_code, 409)

    def test_phase2_request_submit_returns_verification_token_and_verifies_anonymously(self):
        """POST /api/requests/submit returns verification_token; public verify returns minimal non-PII data."""
        import asyncio
        async def seed():
            await db_execute("INSERT INTO components (id, sku, name, category, total_stock, available_stock) VALUES ('comp-tok', 'SKU-TOK', 'ESP32', 'Microcontrollers', 10, 10)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, register_number, role, is_active) VALUES ('stu-tok', 'fb-tok', 'tok@kgkite.ac.in', 'Token Student', '711721104088', 'student', 1)")
        asyncio.run(seed())

        app.dependency_overrides[get_current_user] = lambda: {"uid": "stu-tok", "firebase_uid": "fb-tok", "email": "tok@kgkite.ac.in", "name": "Token Student", "role": "student"}
        res_sub = self.client.post("/api/requests/submit", json={"student_id": "stu-tok", "component_id": "comp-tok", "quantity": 1, "notes": "IoT"})
        self.assertEqual(res_sub.status_code, 200)
        body = res_sub.json()
        self.assertIn("verification_token", body)
        self.assertTrue(body["verification_token"])
        self.assertGreaterEqual(len(body["verification_token"]), 20)

        # Anonymous verification using returned token succeeds with zero PII
        app.dependency_overrides.clear()
        res_ver = self.client.get(f"/api/requests/verify/{body['verification_token']}")
        self.assertEqual(res_ver.status_code, 200)
        vdata = res_ver.json()
        self.assertTrue(vdata["valid"])
        self.assertEqual(vdata["component_name"], "ESP32")
        self.assertNotIn("student_name", vdata)
        self.assertNotIn("student_email", vdata)
        self.assertNotIn("student_register_no", vdata)

    def test_phase2_password_reset_works_without_admin_session(self):
        """Unauthenticated /api/auth/reset-link succeeds without Admin session and ResetPasswordPage has no /api/query usage."""
        app.dependency_overrides.clear()
        res = self.client.post("/api/auth/reset-link", json={"email": "student@kgkite.ac.in"})
        self.assertEqual(res.status_code, 200)

        reset_page_path = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "frontend", "src", "pages", "ResetPasswordPage.tsx"))
        with open(reset_page_path, "r", encoding="utf-8") as f:
            content = f.read()
        self.assertNotIn("d1Client", content)
        self.assertNotIn("password_resets", content)

    def test_phase2_firestore_rules_enforce_active_user_and_prevent_stale_claims(self):
        """Static verification that firestore.rules enforces authoritative profile roles, active users, and strict student request allowlist."""
        rules_path = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "firestore.rules"))
        with open(rules_path, "r", encoding="utf-8") as f:
            rules = f.read()
        self.assertIn("userProfileExists() &&", rules)
        self.assertIn("getUserData().is_active == true", rules)
        self.assertIn("hasConsistentRoleClaim", rules)
        self.assertIn("getUserData().role in [\"admin\", \"super_admin\"]", rules)
        self.assertIn("hasOnlyAllowedFields([", rules)
        self.assertIn("'student_id', 'student_email', 'component_id', 'quantity',", rules)
        self.assertIn("'status', 'notes', 'purpose', 'created_at', 'updated_at'", rules)
        self.assertIn("data.quantity is int", rules)
        self.assertIn("data.quantity > 0", rules)
        self.assertNotIn("!userProfileExists()", rules)
        self.assertIn("allow create, update, delete: if false;", rules)

    def test_phase2_round3_sql_nested_derived_table_and_comma_join_bypasses(self):
        """Round 3 Task 2 (Phase 2): /api/query endpoint is removed."""
        app.dependency_overrides[get_current_user] = lambda: {"uid": "usr-admin-1", "role": "admin"}
        res = self.client.post(
            "/api/query",
            json={"sql": "SELECT x.id FROM (SELECT id FROM profiles) AS x, requests r WHERE x.id = r.student_id", "args": []},
        )
        self.assertIn(res.status_code, (404, 405))

    def test_phase2_round3_password_reset_link_oobcode_and_inactive_guard(self):
        """Round 3 Task 5: Active user receives /reset-password?mode=resetPassword&oobCode=...; inactive user does not."""
        import asyncio
        from unittest.mock import AsyncMock
        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('pwd-act', 'fb-pwd-act', 'pwdactive@kgkite.ac.in', 'Active Pwd', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('pwd-inact', 'fb-pwd-inact', 'pwdinactive@kgkite.ac.in', 'Inactive Pwd', 'student', 0)")
        asyncio.run(seed())

        app.dependency_overrides.clear()
        fake_fb_link = "https://ei-hub-9a4a2.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=TEST_OOB_123&apiKey=FAKE&continueUrl=http://localhost:3000/reset-password"

        with patch("app.main.ensure_firebase_initialized", return_value=True), \
             patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.generate_password_reset_link", return_value=fake_fb_link) as mock_gen, \
             patch("app.main.send_brevo_email", new_callable=AsyncMock) as mock_email:
            # 1. Active user -> generates link & sends email containing /reset-password?mode=resetPassword&oobCode=TEST_OOB_123
            res_act = self.client.post("/api/auth/reset-link", json={"email": "pwdactive@kgkite.ac.in"})
            self.assertEqual(res_act.status_code, 200)
            mock_gen.assert_called_once()
            mock_email.assert_called_once()
            sent_html = mock_email.call_args[0][2]
            self.assertIn("/reset-password?mode=resetPassword&oobCode=TEST_OOB_123", sent_html)

            mock_gen.reset_mock()
            mock_email.reset_mock()

            # 2. Inactive user -> generic 200 response, NO link generated or email sent
            res_inact = self.client.post("/api/auth/reset-link", json={"email": "pwdinactive@kgkite.ac.in"})
            self.assertEqual(res_inact.status_code, 200)
            mock_gen.assert_not_called()
            mock_email.assert_not_called()

    def test_phase2_round3_d1_migration_idempotency_uniqueness_and_backfill(self):
        """Round 3 Task 6: Version-tracked migration is idempotent, preserves rows, enforces unique tokens, and backfills safely."""
        import sqlite3
        import tempfile
        from migrations.migrate import run_sqlite_migrations

        with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tf:
            tmp_db = tf.name

        try:
            conn = sqlite3.connect(tmp_db)
            conn.execute("CREATE TABLE requests (id VARCHAR(255) PRIMARY KEY, student_id VARCHAR(255), status VARCHAR(255))")
            conn.execute("CREATE TABLE profiles (id VARCHAR(255) PRIMARY KEY, firebase_uid VARCHAR(255), email VARCHAR(255), is_active INTEGER DEFAULT 1)")
            conn.execute("INSERT INTO requests (id, student_id, status) VALUES ('legacy-req-1', 'stu-1', 'approved')")
            conn.commit()
            conn.close()

            # First run applies migrations 001 + 002 + 003 + 004 and backfills legacy row
            applied1, backfilled1 = run_sqlite_migrations(tmp_db, backfill=True)
            self.assertEqual(applied1, ["001_add_request_verification_token", "002_backfill_request_verification_tokens_d1", "003_add_request_code_and_profile_sync_status", "004_add_account_deletion_recovery"])
            self.assertEqual(backfilled1, 1)

            # Second run is a safe no-op
            applied2, backfilled2 = run_sqlite_migrations(tmp_db, backfill=True)
            self.assertEqual(applied2, [])
            self.assertEqual(backfilled2, 0)

            # Verify legacy data preserved and unique index rejects duplicates
            conn = sqlite3.connect(tmp_db)
            row = conn.execute("SELECT id, student_id, status, verification_token FROM requests WHERE id = 'legacy-req-1'").fetchone()
            self.assertEqual(row[0], "legacy-req-1")
            self.assertEqual(row[1], "stu-1")
            self.assertTrue(row[3])
            with self.assertRaises(sqlite3.IntegrityError):
                conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('dup-req', 'stu-2', 'pending', ?)", (row[3],))
            conn.close()
        finally:
            if os.path.exists(tmp_db):
                os.remove(tmp_db)

    @patch.dict(os.environ, {"ENV": "production"})
    def test_phase2_final_conflicting_identity_resolution_and_normal_linking(self):
        """Final Review 1: Conflicting profile A (id=student-001, fb=firebase-123) vs B (id=firebase-123, fb=firebase-other) returns 409."""
        import asyncio
        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('student-001', 'firebase-123', 's1@kgkite.ac.in', 'Student One', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('firebase-123', 'firebase-other', 's2@kgkite.ac.in', 'Student Two', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('normal-id', 'fb-normal', 'normal@kgkite.ac.in', 'Normal User', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('unbound-id', '', 'unbound@kgkite.ac.in', 'Unbound User', 'student', 1)")
        asyncio.run(seed())

        # 1. Authentication using firebase-123 must return HTTP 409
        app.dependency_overrides.clear()
        with patch("firebase_admin.auth.verify_id_token", return_value={"uid": "firebase-123", "email": "s1@kgkite.ac.in", "name": "Student One"}):
            res_auth_409 = self.client.get("/api/profiles", headers={"Authorization": "Bearer header.payload.sig"})
            self.assertEqual(res_auth_409.status_code, 409)

        # 2. /api/profiles must also reject this ambiguous mapping when current_user is provided
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "student-001",
            "firebase_uid": "firebase-123",
            "email": "s1@kgkite.ac.in",
            "role": "student",
        }
        res_prof_409 = self.client.get("/api/profiles")
        self.assertEqual(res_prof_409.status_code, 409)

        # 3. Normal single-profile Firebase UID mapping works
        app.dependency_overrides.clear()
        with patch("firebase_admin.auth.verify_id_token", return_value={"uid": "fb-normal", "email": "normal@kgkite.ac.in", "name": "Normal User"}):
            res_normal = self.client.get("/api/profiles", headers={"Authorization": "Bearer header.payload.sig"})
            self.assertEqual(res_normal.status_code, 200)
            self.assertEqual(res_normal.json()["id"], "normal-id")

        # 4. Legitimate empty-UID email linking works and binds firebase_uid (requires email_verified=True)
        with patch("firebase_admin.auth.verify_id_token", return_value={"uid": "fb-unbound-new", "email": "unbound@kgkite.ac.in", "email_verified": True, "name": "Unbound User"}):
            res_link = self.client.get("/api/profiles", headers={"Authorization": "Bearer header.payload.sig"})
            self.assertEqual(res_link.status_code, 200)
            self.assertEqual(res_link.json()["id"], "unbound-id")
            self.assertEqual(res_link.json()["firebase_uid"], "fb-unbound-new")

    def test_phase2_final_firebase_initialization_contract_and_flows(self):
        """Final Review 3: Verify ensure_firebase_initialized() boolean contract across all init states and downstream flows."""
        import asyncio
        from app.main import ensure_firebase_initialized

        # 1. Firebase already initialized -> returns True explicitly
        with patch("app.main.firebase_admin._apps", {"default": True}):
            res_already = ensure_firebase_initialized()
            self.assertIs(res_already, True)

        # 2. Firebase successfully initialized via FIREBASE_CREDENTIALS -> returns True explicitly
        fake_creds = json.dumps({"type": "service_account", "project_id": "ei-hub-test"})
        with patch("app.main.firebase_admin._apps", {}), \
             patch.dict(os.environ, {"FIREBASE_CREDENTIALS": fake_creds}, clear=False), \
             patch("app.main.credentials.Certificate", return_value=MagicMock()), \
             patch("app.main.firebase_admin.initialize_app") as mock_init:
            res_ok = ensure_firebase_initialized()
            self.assertIs(res_ok, True)
            mock_init.assert_called_once()

        # 3. Firebase initialization failure -> returns False explicitly (never None)
        with patch("app.main.firebase_admin._apps", {}), \
             patch.dict(os.environ, {"FIREBASE_CREDENTIALS": "{bad-json"}, clear=False), \
             patch("app.main.os.path.exists", return_value=False):
            res_fail = ensure_firebase_initialized()
            self.assertIs(res_fail, False)

        # 4. Firebase credentials unavailable -> returns False explicitly (never None)
        clean_env = {k: v for k, v in os.environ.items() if k not in (
            "FIREBASE_CREDENTIALS", "FIREBASE_SERVICE_ACCOUNT_JSON",
            "FIREBASE_PRIVATE_KEY", "FIREBASE_CLIENT_EMAIL", "FIREBASE_SERVICE_ACCOUNT_JSON_PATH"
        )}
        with patch("app.main.firebase_admin._apps", {}), \
             patch.dict(os.environ, clean_env, clear=True), \
             patch("app.main.os.path.exists", return_value=False):
            res_unavail = ensure_firebase_initialized()
            self.assertIs(res_unavail, False)

        # 5 & 6. Password reset link generation & account deactivation after successful initialization
        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('stu-init-ok', 'fb-init-ok', 'initok@kgkite.ac.in', 'Init OK', 'student', 1)")
        asyncio.run(seed())

        from unittest.mock import AsyncMock
        fake_fb_link = "https://ei-hub-9a4a2.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=INIT_OOB_1&apiKey=FAKE"
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.generate_password_reset_link", return_value=fake_fb_link), \
             patch("app.main.send_brevo_email", new_callable=AsyncMock) as mock_email:
            app.dependency_overrides.clear()
            res_pwd = self.client.post("/api/auth/reset-link", json={"email": "initok@kgkite.ac.in"})
            self.assertEqual(res_pwd.status_code, 200)
            mock_email.assert_called_once()

        mock_fb_user = MagicMock()
        mock_fb_user.uid = "fb-init-ok"
        mock_fs_init_ok = MagicMock()
        mock_snap_init_ok = MagicMock()
        mock_snap_init_ok.exists = True
        mock_snap_init_ok.to_dict.return_value = {"id": "stu-init-ok", "firebase_uid": "fb-init-ok", "role": "student", "is_active": True}
        mock_fs_init_ok.collection.return_value.document.return_value.get.return_value = mock_snap_init_ok
        app.dependency_overrides[get_current_user] = lambda: {"uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"}
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user") as mock_upd, \
             patch("app.main.firebase_auth.revoke_refresh_tokens") as mock_rev, \
             patch("app.main._get_firestore_client", return_value=mock_fs_init_ok):
            res_deact = self.client.delete("/api/profiles/stu-init-ok")
            self.assertEqual(res_deact.status_code, 200)
            mock_upd.assert_called_once_with("fb-init-ok", disabled=True)
            mock_rev.assert_called_once_with("fb-init-ok")

    @patch.dict(os.environ, {"ENV": "production"})
    def test_round4_email_verified_required_for_profile_linking(self):
        """Round 4: Only email_verified=True tokens may match/link unbound profiles by email; UID auth still works."""
        import asyncio
        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r4-unbound-ver', '', 'r4ver@kgkite.ac.in', 'Verified Unbound', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r4-unbound-unv', '', 'r4unv@kgkite.ac.in', 'Unverified Unbound', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r4-uid-bound', 'fb-r4-uid', 'r4uid@kgkite.ac.in', 'UID Bound', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r4-conf-a', 'fb-r4-conf-a', 'r4confa@kgkite.ac.in', 'Conf A', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r4-conf-b', 'fb-r4-conf-b', 'r4confb@kgkite.ac.in', 'Conf B', 'student', 1)")
        asyncio.run(seed())

        app.dependency_overrides.clear()

        # 1. Verified email + matching unbound profile -> allowed and links firebase_uid
        with patch("firebase_admin.auth.verify_id_token", return_value={
            "uid": "fb-r4-ver-new", "email": "r4ver@kgkite.ac.in", "email_verified": True, "name": "Verified Unbound"
        }):
            res1 = self.client.get("/api/profiles", headers={"Authorization": "Bearer header.payload.sig"})
            self.assertEqual(res1.status_code, 200)
            self.assertEqual(res1.json()["id"], "r4-unbound-ver")
            self.assertEqual(res1.json()["firebase_uid"], "fb-r4-ver-new")

        # 2. Unverified email + matching unbound profile -> rejected
        with patch("firebase_admin.auth.verify_id_token", return_value={
            "uid": "fb-r4-unv-new", "email": "r4unv@kgkite.ac.in", "email_verified": False, "name": "Unverified Unbound"
        }):
            res2 = self.client.get("/api/profiles", headers={"Authorization": "Bearer header.payload.sig"})
            self.assertEqual(res2.status_code, 403)

        # 3. Unverified email + existing matching Firebase UID -> UID authentication still works
        with patch("firebase_admin.auth.verify_id_token", return_value={
            "uid": "fb-r4-uid", "email": "r4uid@kgkite.ac.in", "email_verified": False, "name": "UID Bound"
        }):
            res3 = self.client.get("/api/profiles", headers={"Authorization": "Bearer header.payload.sig"})
            self.assertEqual(res3.status_code, 200)
            self.assertEqual(res3.json()["id"], "r4-uid-bound")

        # 4. Verified email + conflicting profile identity -> HTTP 409
        with patch("firebase_admin.auth.verify_id_token", return_value={
            "uid": "fb-r4-conf-a", "email": "r4confb@kgkite.ac.in", "email_verified": True, "name": "Conf"
        }):
            res4 = self.client.get("/api/profiles", headers={"Authorization": "Bearer header.payload.sig"})
            self.assertEqual(res4.status_code, 409)

        # 5. Unverified email cannot claim an existing profile through /api/profiles/sync
        with patch("firebase_admin.auth.verify_id_token", return_value={
            "uid": "fb-r4-unv-new", "email": "r4unv@kgkite.ac.in", "email_verified": False, "name": "Unverified Unbound"
        }):
            res5 = self.client.post(
                "/api/profiles/sync",
                json={"id": "r4-unbound-unv", "email": "r4unv@kgkite.ac.in", "full_name": "Attacker"},
                headers={"Authorization": "Bearer header.payload.sig"},
            )
            self.assertEqual(res5.status_code, 403)

    def test_round5_password_reset_link_oobcode_validation_and_safe_failure(self):
        """Round 5: /api/auth/reset-link must never fall back to raw Firebase links when oobCode is missing or malformed."""
        import asyncio
        from unittest.mock import AsyncMock

        async def seed():
            await db_execute(
                "INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) "
                "VALUES ('r5-pwd-user', 'fb-r5-pwd', 'r5pwd@kgkite.ac.in', 'Reset User', 'student', 1)"
            )
        asyncio.run(seed())
        app.dependency_overrides.clear()

        # 1. Valid Firebase reset link with oobCode -> constructs custom frontend URL and sends Brevo email
        valid_fb_link = "https://ei-hub-9a4a2.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=VALID_OOB_CODE_123&apiKey=FAKE"
        with patch.dict(os.environ, {"FRONTEND_URL": "https://app.eihub.example"}, clear=False), \
             patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.generate_password_reset_link", return_value=valid_fb_link), \
             patch("app.main.send_brevo_email", new_callable=AsyncMock) as mock_email:
            res_ok = self.client.post("/api/auth/reset-link", json={"email": "r5pwd@kgkite.ac.in"})
            self.assertEqual(res_ok.status_code, 200)
            self.assertEqual(res_ok.json()["status"], "success")
            mock_email.assert_called_once()
            sent_html = mock_email.call_args[0][2]
            self.assertIn("https://app.eihub.example/reset-password?mode=resetPassword&oobCode=VALID_OOB_CODE_123", sent_html)

        # 2. Missing oobCode -> does NOT fall back to raw Firebase link, does NOT call Brevo, returns generic 200
        missing_oob_link = "https://ei-hub-9a4a2.firebaseapp.com/__/auth/action?mode=resetPassword&apiKey=FAKE"
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.generate_password_reset_link", return_value=missing_oob_link), \
             patch("app.main.send_brevo_email", new_callable=AsyncMock) as mock_email:
            res_missing = self.client.post("/api/auth/reset-link", json={"email": "r5pwd@kgkite.ac.in"})
            self.assertEqual(res_missing.status_code, 200)
            self.assertEqual(res_missing.json(), res_ok.json())
            mock_email.assert_not_called()

        # 3. Malformed reset link / invalid oobCode -> does NOT call Brevo, returns generic 200
        for bad_link in ("not-a-valid-url", "https://example.com/reset?oobCode=bad%20space%20code", ""):
            with patch("app.main.firebase_admin._apps", {"default": True}), \
                 patch("app.main.firebase_auth.generate_password_reset_link", return_value=bad_link), \
                 patch("app.main.send_brevo_email", new_callable=AsyncMock) as mock_email:
                res_bad = self.client.post("/api/auth/reset-link", json={"email": "r5pwd@kgkite.ac.in"})
                self.assertEqual(res_bad.status_code, 200)
                self.assertEqual(res_bad.json(), res_ok.json())
                mock_email.assert_not_called()

        # 4. Non-existent account returns identical generic response without calling Brevo
        from app.main import rate_limiter
        rate_limiter.reset()
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.send_brevo_email", new_callable=AsyncMock) as mock_email:
            res_unknown = self.client.post("/api/auth/reset-link", json={"email": "nobody@kgkite.ac.in"})
            self.assertEqual(res_unknown.status_code, 200)
            self.assertEqual(res_unknown.json(), res_ok.json())
            mock_email.assert_not_called()

    def test_round6_request_submission_requires_verification_token_no_fallback(self):
        """Round 6: /api/requests/submit must persist verification_token and fail safely without fallback on DB/column/conflict errors."""
        import asyncio

        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r6-stu', 'fb-r6-stu', 'r6stu@kgkite.ac.in', 'R6 Student', 'student', 1)")
            await db_execute("INSERT INTO components (id, name, category, total_stock, available_stock) VALUES ('r6-comp', 'ESP32', 'Microcontrollers', 10, 10)")
        asyncio.run(seed())

        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "r6-stu",
            "firebase_uid": "fb-r6-stu",
            "email": "r6stu@kgkite.ac.in",
            "name": "R6 Student",
            "role": "student",
        }

        # 1. Successful request submission with verification_token + receipt verification
        res_ok = self.client.post("/api/requests/submit", json={
            "student_id": "r6-stu",
            "component_id": "r6-comp",
            "quantity": 1,
            "notes": "Round 6 test",
        })
        self.assertEqual(res_ok.status_code, 200)
        body = res_ok.json()
        token = body.get("verification_token")
        self.assertTrue(token and len(token) >= 16)

        # Receipt verification succeeds anonymously with valid token and exposes no PII
        saved_override = app.dependency_overrides.pop(get_current_user, None)
        try:
            res_verify_ok = self.client.get(f"/api/requests/verify/{token}")
            self.assertEqual(res_verify_ok.status_code, 200)
            verify_json = res_verify_ok.json()
            self.assertTrue(verify_json.get("valid"))
            self.assertEqual(verify_json.get("component_name"), "ESP32")
            for pii_key in ("student_email", "email", "phone", "register_number", "roll_number"):
                self.assertNotIn(pii_key, verify_json)
        finally:
            if saved_override is not None:
                app.dependency_overrides[get_current_user] = saved_override

        # Verify frontend QR generator strictly uses verification_token and never predictable request IDs/codes
        pdf_gen_path = os.path.join(os.path.dirname(os.path.dirname(__file__)), "frontend", "src", "utils", "pdfGenerator.ts")
        with open(pdf_gen_path, "r", encoding="utf-8") as f:
            pdf_src = f.read()
        self.assertIn("if (request.verification_token)", pdf_src)
        self.assertIn("/verify-receipt/${request.verification_token}", pdf_src)
        self.assertNotIn("/verify-receipt/${request.id}", pdf_src)
        self.assertNotIn("/verify-receipt/${request.request_code}", pdf_src)

        # 2. Missing verification_token column -> 503 without SQL/column leak and no request created
        from app.main import db_query as real_db_query
        async def mock_missing_col(sql, params=None):
            if "INSERT INTO requests" in sql:
                raise Exception("no such column: verification_token")
            return await real_db_query(sql, params)

        with patch("app.main.db_query", side_effect=mock_missing_col):
            res_missing = self.client.post("/api/requests/submit", json={
                "student_id": "r6-stu",
                "component_id": "r6-comp",
                "quantity": 1,
            })
            self.assertEqual(res_missing.status_code, 503)
            self.assertNotIn("verification_token", res_missing.text.lower())
            self.assertNotIn("insert into", res_missing.text.lower())

        # 3. General DB insert failure -> 503 without internal exception/SQL leak
        async def mock_db_fail(sql, params=None):
            if "INSERT INTO requests" in sql:
                raise RuntimeError("D1 internal SQLITE_BUSY error")
            return await real_db_query(sql, params)

        with patch("app.main.db_query", side_effect=mock_db_fail):
            res_fail = self.client.post("/api/requests/submit", json={
                "student_id": "r6-stu",
                "component_id": "r6-comp",
                "quantity": 1,
            })
            self.assertEqual(res_fail.status_code, 503)
            self.assertNotIn("sqlite_busy", res_fail.text.lower())

        # 4. Duplicate token conflict -> 409 without fallback insert
        async def mock_dup_token(sql, params=None):
            if "INSERT INTO requests" in sql:
                raise Exception("UNIQUE constraint failed: requests.verification_token")
            return await real_db_query(sql, params)

        with patch("app.main.db_query", side_effect=mock_dup_token):
            res_dup = self.client.post("/api/requests/submit", json={
                "student_id": "r6-stu",
                "component_id": "r6-comp",
                "quantity": 1,
            })
            self.assertEqual(res_dup.status_code, 409)
            self.assertNotIn("requests.verification_token", res_dup.text.lower())

        # Confirm only the 1 valid request exists in DB (none from failed attempts)
        async def count_reqs():
            return await real_db_query("SELECT COUNT(*) as cnt FROM requests WHERE student_id = 'r6-stu'")
        self.assertEqual(asyncio.run(count_reqs())[0]["cnt"], 1)

    @patch.dict(os.environ, {"ENV": "production"})
    def test_round8_3way_account_sync_partial_failures_and_recovery(self):
        """Round 8: Deactivation, reactivation, Firestore + Firebase partial failures, idempotency, and retry-sync recovery."""
        import asyncio
        from app.main import ACCOUNT_SYNC_RETRY_STATE

        async def seed():
            await db_execute(
                "INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) "
                "VALUES ('r8-stu', 'fb-r8-stu', 'r8stu@kgkite.ac.in', 'R8 Student', 'student', 1)"
            )
            await db_execute(
                "INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) "
                "VALUES ('r8-hist-req', 'r8-stu', 'r8-hist-comp', 1, 'returned', '2026-01-01T00:00:00Z')"
            )
        asyncio.run(seed())
        ACCOUNT_SYNC_RETRY_STATE.clear()
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "usr-admin-real",
            "firebase_uid": "fb-admin",
            "email": "admin@kgkite.ac.in",
            "role": "admin",
        }

        mock_fb_user = MagicMock()
        mock_fb_user.uid = "fb-r8-stu"

        # 1. Firebase disable succeeds, Firestore update fails -> 502, D1 stays inactive, retry state recorded
        mock_fs_fail = MagicMock()
        mock_doc_ref = MagicMock()
        mock_snap = MagicMock()
        mock_snap.exists = True
        mock_snap.to_dict.return_value = {
            "id": "r8-stu",
            "firebase_uid": "fb-r8-stu",
            "role": "student",
            "is_active": True,
        }
        mock_doc_ref.get.return_value = mock_snap
        mock_doc_ref.update.side_effect = RuntimeError("Firestore unavailable")
        mock_fs_fail.collection.return_value.document.return_value = mock_doc_ref

        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user") as mock_upd, \
             patch("app.main.firebase_auth.revoke_refresh_tokens") as mock_rev, \
             patch("app.main._get_firestore_client", return_value=mock_fs_fail):
            res_fs_fail = self.client.delete("/api/profiles/r8-stu")
            self.assertEqual(res_fs_fail.status_code, 502)
            mock_upd.assert_called_once_with("fb-r8-stu", disabled=True)
            mock_rev.assert_called_once_with("fb-r8-stu")
            self.assertIn("r8-stu", ACCOUNT_SYNC_RETRY_STATE)
            self.assertTrue(ACCOUNT_SYNC_RETRY_STATE["r8-stu"]["fb"])
            self.assertFalse(ACCOUNT_SYNC_RETRY_STATE["r8-stu"]["fs"])

        # D1 is_active must be 0
        row_after_fail = asyncio.run(db_query("SELECT is_active FROM profiles WHERE id = 'r8-stu'"))[0]
        self.assertEqual(row_after_fail["is_active"], 0)

        # 2. Recovery via /api/profiles/{id}/retry-sync when Firestore is healthy
        mock_fs_ok = MagicMock()
        mock_snap_present = MagicMock()
        mock_snap_present.exists = True
        mock_snap_present.to_dict.return_value = {
            "id": "r8-stu",
            "firebase_uid": "fb-r8-stu",
            "role": "student",
            "is_active": False,
        }
        mock_fs_ok.collection.return_value.document.return_value.get.return_value = mock_snap_present

        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user"), \
             patch("app.main.firebase_auth.revoke_refresh_tokens"), \
             patch("app.main._get_firestore_client", return_value=mock_fs_ok):
            res_retry = self.client.post("/api/profiles/r8-stu/retry-sync")
            self.assertEqual(res_retry.status_code, 200)
            self.assertNotIn("r8-stu", ACCOUNT_SYNC_RETRY_STATE)

            # Repeated deactivation is idempotent
            res_deact_again = self.client.delete("/api/profiles/r8-stu")
            self.assertEqual(res_deact_again.status_code, 200)

        # 3. Firestore update succeeds, Firebase disable fails -> 502, D1 stays inactive, retry state recorded
        mock_snap_exists = MagicMock()
        mock_snap_exists.exists = True
        mock_snap_exists.to_dict.return_value = {
            "id": "r8-stu",
            "firebase_uid": "fb-r8-stu",
            "role": "student",
            "is_active": False,
        }
        mock_doc_ok = MagicMock()
        mock_doc_ok.get.return_value = mock_snap_exists
        mock_fs_ok2 = MagicMock()
        mock_fs_ok2.collection.return_value.document.return_value = mock_doc_ok

        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user", side_effect=RuntimeError("Firebase Auth outage")), \
             patch("app.main._get_firestore_client", return_value=mock_fs_ok2):
            res_fb_fail = self.client.put("/api/profiles/r8-stu", json={"is_active": False})
            self.assertEqual(res_fb_fail.status_code, 502)
            mock_doc_ok.update.assert_called()
            self.assertIn("r8-stu", ACCOUNT_SYNC_RETRY_STATE)
            self.assertFalse(ACCOUNT_SYNC_RETRY_STATE["r8-stu"]["fb"])
            self.assertTrue(ACCOUNT_SYNC_RETRY_STATE["r8-stu"]["fs"])

        # 4. Reactivation fails if Firestore fails -> rolls back D1 and Firebase Auth
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user") as mock_react_upd, \
             patch("app.main._get_firestore_client", return_value=mock_fs_fail):
            res_react_fail = self.client.put("/api/profiles/r8-stu", json={"is_active": True})
            self.assertEqual(res_react_fail.status_code, 502)
            # Must have called disabled=False then rolled back with disabled=True
            mock_react_upd.assert_any_call("fb-r8-stu", disabled=False)
            mock_react_upd.assert_any_call("fb-r8-stu", disabled=True)
            row_rb = asyncio.run(db_query("SELECT is_active FROM profiles WHERE id = 'r8-stu'"))[0]
            self.assertEqual(row_rb["is_active"], 0)

        # 5. Reactivation succeeds when both Firebase and Firestore succeed, and repeated reactivation is idempotent
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user"), \
             patch("app.main._get_firestore_client", return_value=mock_fs_ok2):
            res_react_ok = self.client.put("/api/profiles/r8-stu", json={"is_active": True})
            self.assertEqual(res_react_ok.status_code, 200)
            self.assertTrue(res_react_ok.json()["user"]["is_active"])
            res_react_again = self.client.put("/api/profiles/r8-stu", json={"is_active": True})
            self.assertEqual(res_react_again.status_code, 200)

    @patch.dict(os.environ, {"ENV": "production"})
    def test_round8_email_verified_required_for_new_profile_creation(self):
        """Round 8: /api/profiles/sync requires email_verified=True and @kgkite.ac.in before creating a new profile."""
        app.dependency_overrides.clear()

        # 1. Unverified institutional email -> 403
        with patch("firebase_admin.auth.verify_id_token", return_value={
            "uid": "fb-r8-new-unv", "email": "newunv@kgkite.ac.in", "email_verified": False, "name": "New Unverified"
        }):
            res_unv = self.client.post("/api/profiles/sync", json={"full_name": "New Unverified"}, headers={"Authorization": "Bearer h.p.s"})
            self.assertEqual(res_unv.status_code, 403)

        # 2. Missing email_verified -> 403
        with patch("firebase_admin.auth.verify_id_token", return_value={
            "uid": "fb-r8-new-missing", "email": "newmiss@kgkite.ac.in", "name": "Missing Verified"
        }):
            res_miss = self.client.post("/api/profiles/sync", json={"full_name": "Missing Verified"}, headers={"Authorization": "Bearer h.p.s"})
            self.assertEqual(res_miss.status_code, 403)

        # 3. Verified non-institutional email -> 403
        with patch("firebase_admin.auth.verify_id_token", return_value={
            "uid": "fb-r8-new-ext", "email": "ext@gmail.com", "email_verified": True, "name": "External"
        }):
            res_ext = self.client.post("/api/profiles/sync", json={"full_name": "External"}, headers={"Authorization": "Bearer h.p.s"})
            self.assertEqual(res_ext.status_code, 403)

        # 4. Missing email claim -> 403
        with patch("firebase_admin.auth.verify_id_token", return_value={
            "uid": "fb-r8-no-email", "email_verified": True, "name": "No Email"
        }):
            res_no_email = self.client.post("/api/profiles/sync", json={"email": "forged@kgkite.ac.in", "full_name": "No Email"}, headers={"Authorization": "Bearer h.p.s"})
            self.assertEqual(res_no_email.status_code, 403)

        # 5. Verified institutional email -> 200 creates profile
        with patch("firebase_admin.auth.verify_id_token", return_value={
            "uid": "fb-r8-new-ok", "email": "newok@kgkite.ac.in", "email_verified": True, "name": "New Verified"
        }), patch("app.main._get_firestore_client", return_value=MagicMock()):
            res_ok = self.client.post("/api/profiles/sync", json={"full_name": "New Verified"}, headers={"Authorization": "Bearer h.p.s"})
            self.assertEqual(res_ok.status_code, 200)
            self.assertEqual(res_ok.json()["email"], "newok@kgkite.ac.in")

    def test_round8_admin_sql_dangerous_functions_and_concurrent_request_codes(self):
        """Round 8: /api/query blocks dangerous SQLite functions; submit_request retries safely on request_code collision."""
        import asyncio

        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r8-adm', 'fb-r8-adm', 'r8adm@kgkite.ac.in', 'R8 Admin', 'admin', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r8-req-stu1', 'fb-r8-rs1', 'r8rs1@kgkite.ac.in', 'RS1', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r8-req-stu2', 'fb-r8-rs2', 'r8rs2@kgkite.ac.in', 'RS2', 'student', 1)")
            await db_execute("INSERT INTO components (id, name, category, total_stock, available_stock) VALUES ('r8-comp', 'Arduino', 'Boards', 10, 10)")
        asyncio.run(seed())

        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "r8-adm", "firebase_uid": "fb-r8-adm", "email": "r8adm@kgkite.ac.in", "role": "admin"
        }
        res_sql = self.client.post("/api/query", json={"sql": "SELECT sqlite_version() FROM profiles", "args": []})
        self.assertIn(res_sql.status_code, (404, 405))

        # Simulated request_code collision retries cleanly to next sequential REQ-N
        from app.main import db_query as real_db_query
        insert_calls = {"n": 0}
        async def mock_collision(sql, params=None):
            if "INSERT INTO requests" in sql:
                insert_calls["n"] += 1
                if insert_calls["n"] == 1:
                    raise Exception("UNIQUE constraint failed: requests.request_code")
            return await real_db_query(sql, params)

        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "r8-req-stu1", "firebase_uid": "fb-r8-rs1", "email": "r8rs1@kgkite.ac.in", "name": "RS1", "role": "student"
        }
        with patch("app.main.db_query", side_effect=mock_collision):
            res_c1 = self.client.post("/api/requests/submit", json={
                "student_id": "r8-req-stu1", "component_id": "r8-comp", "quantity": 1
            })
            self.assertEqual(res_c1.status_code, 200)
            self.assertEqual(insert_calls["n"], 2)
            code1 = res_c1.json()["request_code"]

        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "r8-req-stu2", "firebase_uid": "fb-r8-rs2", "email": "r8rs2@kgkite.ac.in", "name": "RS2", "role": "student"
        }
        res_c2 = self.client.post("/api/requests/submit", json={
            "student_id": "r8-req-stu2", "component_id": "r8-comp", "quantity": 1
        })
        self.assertEqual(res_c2.status_code, 200)
        code2 = res_c2.json()["request_code"]
        self.assertNotEqual(code1, code2)

    @patch.dict(os.environ, {"ENV": "production"})
    def test_round9_strict_firebase_uid_matching_and_no_email_fallback(self):
        """Round 9: Stored firebase_uid must never fall back to get_user_by_email and must fail closed on mismatch."""
        import asyncio

        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r9-uid-1', 'fb-r9-1', 'r9u1@kgkite.ac.in', 'R9 User 1', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r9-no-uid', '', 'r9nouid@kgkite.ac.in', 'R9 No UID', 'student', 1)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r9-other', 'fb-r9-conflict', 'r9other@kgkite.ac.in', 'R9 Other', 'student', 1)")
            await db_execute("INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES ('r9-hist', 'r9-uid-1', 'c1', 1, 'returned', '2026-01-01T00:00:00Z')")
        asyncio.run(seed())

        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
        }

        mock_fs_ok = MagicMock()
        mock_snap = MagicMock()
        mock_snap.exists = True
        mock_snap.to_dict.return_value = {"id": "r9-uid-1", "firebase_uid": "fb-r9-1", "role": "student", "is_active": True}
        mock_fs_ok.collection.return_value.document.return_value.get.return_value = mock_snap

        # 1. Stored firebase_uid not found -> PUT deactivation returns 404, DELETE is idempotent (200); get_user_by_email must NOT be called
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", side_effect=Exception("USER_NOT_FOUND")), \
             patch("app.main.firebase_auth.get_user_by_email") as mock_by_email, \
             patch("app.main._get_firestore_client", return_value=mock_fs_ok):
            res_put_missing = self.client.put("/api/profiles/r9-uid-1", json={"is_active": False})
            self.assertEqual(res_put_missing.status_code, 404)
            res_missing_uid = self.client.delete("/api/profiles/r9-uid-1")
            self.assertEqual(res_missing_uid.status_code, 200)
            mock_by_email.assert_not_called()

        # 2. Firebase returns an unexpected different UID -> 409 fail closed (re-activate profile first or test PUT deactivation)
        wrong_fb_user = MagicMock()
        wrong_fb_user.uid = "fb-different-user"
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=wrong_fb_user), \
             patch("app.main.firebase_auth.update_user") as mock_upd, \
             patch("app.main._get_firestore_client", return_value=mock_fs_ok):
            res_mismatch = self.client.put("/api/profiles/r9-uid-1", json={"is_active": False})
            self.assertEqual(res_mismatch.status_code, 409)
            mock_upd.assert_not_called()

        # 3. Profile without stored firebase_uid: PUT deactivation email lookup returning conflicting UID -> 409; DELETE never resolves UID by email (200, zero update_user)
        conf_fb_user = MagicMock()
        conf_fb_user.uid = "fb-r9-conflict"
        conf_fb_user.email = "r9nouid@kgkite.ac.in"
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user_by_email", return_value=conf_fb_user), \
             patch("app.main.firebase_auth.update_user") as mock_upd, \
             patch("app.main._get_firestore_client", return_value=mock_fs_ok):
            res_put_conf = self.client.put("/api/profiles/r9-no-uid", json={"is_active": False})
            self.assertEqual(res_put_conf.status_code, 409)
            res_conf = self.client.delete("/api/profiles/r9-no-uid")
            self.assertEqual(res_conf.status_code, 200)
            mock_upd.assert_not_called()

    @patch.dict(os.environ, {"ENV": "production"})
    def test_round9_firestore_missing_doc_fail_closed_and_durable_retry(self):
        """Round 9: Missing Firestore doc returns 502; reactivation keeps D1 inactive on failure; durable retry survives restart and prevents concurrent workers."""
        import asyncio
        from app.main import ACCOUNT_SYNC_RETRY_STATE, MAX_SYNC_RETRY_ATTEMPTS

        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r9-dur', 'fb-r9-dur', 'r9dur@kgkite.ac.in', 'R9 Durable', 'student', 0)")
            await db_execute("INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES ('r9-dur-h', 'r9-dur', 'c1', 1, 'returned', '2026-01-01T00:00:00Z')")
        asyncio.run(seed())

        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
        }

        mock_fb_user = MagicMock()
        mock_fb_user.uid = "fb-r9-dur"

        # 1. Missing Firestore doc during reactivation -> 502, D1 is_active stays 0, durable state persisted in D1
        mock_fs_missing = MagicMock()
        mock_snap_missing = MagicMock()
        mock_snap_missing.exists = False
        mock_fs_missing.collection.return_value.document.return_value.get.return_value = mock_snap_missing

        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user"), \
             patch("app.main._get_firestore_client", return_value=mock_fs_missing):
            res_react = self.client.put("/api/profiles/r9-dur", json={"is_active": True})
            self.assertEqual(res_react.status_code, 502)

        row_d1 = asyncio.run(db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r9-dur'"))[0]
        self.assertEqual(row_d1["is_active"], 0)
        sync_json = json.loads(row_d1["auth_sync_status"])
        self.assertEqual(sync_json["op"], "enable")
        self.assertEqual(sync_json["status"], "pending_active")
        self.assertEqual(sync_json["err"], "FirestoreDocumentNotFound")

        # 2. Simulate backend restart (clear in-memory cache) and test durable retry recovery
        ACCOUNT_SYNC_RETRY_STATE.clear()
        mock_fs_ok = MagicMock()
        mock_snap_ok = MagicMock()
        mock_snap_ok.exists = True
        mock_snap_ok.to_dict.return_value = {
            "id": "r9-dur",
            "firebase_uid": "fb-r9-dur",
            "role": "student",
            "is_active": False,
        }
        mock_fs_ok.collection.return_value.document.return_value.get.return_value = mock_snap_ok

        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user"), \
             patch("app.main._get_firestore_client", return_value=mock_fs_ok):
            res_retry = self.client.post("/api/profiles/r9-dur/retry-sync")
            self.assertEqual(res_retry.status_code, 200)
            self.assertTrue(res_retry.json()["is_active"])

        row_recovered = asyncio.run(db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r9-dur'"))[0]
        self.assertEqual(row_recovered["is_active"], 1)
        self.assertEqual(row_recovered["auth_sync_status"], "synced")

        # 3. Concurrent retry worker blocked (409) and retry limit enforced (429)
        asyncio.run(db_execute(
            "UPDATE profiles SET auth_sync_status = ? WHERE id = 'r9-dur'",
            [json.dumps({"op": "disable", "status": "pending_disabled", "in_progress": True, "attempts": 1})]
        ))
        self.assertEqual(self.client.post("/api/profiles/r9-dur/retry-sync").status_code, 409)

        asyncio.run(db_execute(
            "UPDATE profiles SET auth_sync_status = ? WHERE id = 'r9-dur'",
            [json.dumps({"op": "disable", "status": "pending_disabled", "in_progress": False, "attempts": MAX_SYNC_RETRY_ATTEMPTS})]
        ))
        self.assertEqual(self.client.post("/api/profiles/r9-dur/retry-sync").status_code, 429)

        # 4. Retry on deleted/non-existent profile -> 404
        self.assertEqual(self.client.post("/api/profiles/nonexistent-r9/retry-sync").status_code, 404)

    def test_round9_request_code_column_required_no_fallback(self):
        """Round 9: /api/requests/submit must fail with 503 if request_code column is missing (no fallback)."""
        import asyncio
        from app.main import db_query as real_db_query

        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r9-req-stu', 'fb-r9-rs', 'r9rs@kgkite.ac.in', 'R9 RS', 'student', 1)")
            await db_execute("INSERT INTO components (id, name, category, total_stock, available_stock) VALUES ('r9-comp', 'ESP8266', 'MCUs', 5, 5)")
        asyncio.run(seed())

        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "r9-req-stu", "firebase_uid": "fb-r9-rs", "email": "r9rs@kgkite.ac.in", "name": "R9 RS", "role": "student"
        }

        async def mock_no_req_code(sql, params=None):
            if "request_code" in sql:
                raise Exception("no such column: request_code")
            return await real_db_query(sql, params)

        with patch("app.main.db_query", side_effect=mock_no_req_code):
            res = self.client.post("/api/requests/submit", json={
                "student_id": "r9-req-stu", "component_id": "r9-comp", "quantity": 1
            })
            self.assertEqual(res.status_code, 503)

    @patch.dict(os.environ, {"ENV": "production"})
    def test_round10_firestore_uid_doc_required_and_staged_reactivation_order(self):
        """Round 10: Legacy Firestore doc cannot substitute for profiles/{firebase_uid}; Stage 3 D1 failure keeps pending_final_activation."""
        import asyncio
        from app.main import ACCOUNT_SYNC_RETRY_STATE, db_execute as real_db_execute

        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r10-d1-id', 'fb-r10-uid', 'r10@kgkite.ac.in', 'R10 User', 'student', 0)")
            await db_execute("INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES ('r10-hist', 'r10-d1-id', 'c1', 1, 'returned', '2026-01-01T00:00:00Z')")
        asyncio.run(seed())
        ACCOUNT_SYNC_RETRY_STATE.clear()

        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
        }

        mock_fb_user = MagicMock()
        mock_fb_user.uid = "fb-r10-uid"

        # 1. Only legacy profiles/{d1_id} exists while profiles/{fb_uid} is missing -> MUST fail (502)
        def make_doc_mock(exists_by_id: dict):
            mock_fs = MagicMock()
            def _doc(doc_id):
                d = MagicMock()
                snap = MagicMock()
                snap.exists = exists_by_id.get(doc_id, False)
                snap.to_dict.return_value = {
                    "id": "r10-d1-id",
                    "firebase_uid": doc_id,
                    "role": "student",
                    "is_active": False,
                } if snap.exists else None
                d.get.return_value = snap
                return d
            mock_fs.collection.return_value.document.side_effect = _doc
            return mock_fs

        fs_legacy_only = make_doc_mock({"r10-d1-id": True, "fb-r10-uid": False})
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user"), \
             patch("app.main._get_firestore_client", return_value=fs_legacy_only):
            res_legacy = self.client.put("/api/profiles/r10-d1-id", json={"is_active": True})
            self.assertEqual(res_legacy.status_code, 502)

        row_after_legacy = asyncio.run(db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r10-d1-id'"))[0]
        self.assertEqual(row_after_legacy["is_active"], 0)
        self.assertEqual(json.loads(row_after_legacy["auth_sync_status"])["err"], "FirestoreDocumentNotFound")

        # 2. Both docs exist, Stage 2 succeeds, Stage 3 final D1 activation fails -> compensates Firebase + Firestore back to inactive (503, D1 stays 0)
        fs_both = make_doc_mock({"r10-d1-id": True, "fb-r10-uid": True})
        async def fail_final_d1_activation(sql, params=None):
            if "SET is_active = 1" in sql and "auth_sync_status = 'synced'" in sql:
                raise RuntimeError("D1 transient outage during final activation")
            return await real_db_execute(sql, params)

        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user") as mock_stage3_upd, \
             patch("app.main.firebase_auth.revoke_refresh_tokens") as mock_stage3_rev, \
             patch("app.main._get_firestore_client", return_value=fs_both), \
             patch("app.main.db_execute", side_effect=fail_final_d1_activation):
            res_stage3_fail = self.client.put("/api/profiles/r10-d1-id", json={"is_active": True})
            self.assertEqual(res_stage3_fail.status_code, 503)
            mock_stage3_upd.assert_any_call("fb-r10-uid", disabled=True)
            mock_stage3_rev.assert_called_once_with("fb-r10-uid")

        row_stage3 = asyncio.run(db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r10-d1-id'"))[0]
        self.assertEqual(row_stage3["is_active"], 0)
        self.assertEqual(row_stage3["auth_sync_status"], "synced")

        # 3. Subsequent clean reactivation succeeds and marks synced
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user"), \
             patch("app.main._get_firestore_client", return_value=fs_both):
            res_recover = self.client.put("/api/profiles/r10-d1-id", json={"is_active": True})
            self.assertEqual(res_recover.status_code, 200)
            self.assertTrue(res_recover.json()["user"]["is_active"])

        row_final = asyncio.run(db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r10-d1-id'"))[0]
        self.assertEqual(row_final["is_active"], 1)
        self.assertEqual(row_final["auth_sync_status"], "synced")

        # 4. Deactivation during pending reactivation overrides stale retry intent
        asyncio.run(db_execute(
            "UPDATE profiles SET is_active = 0, auth_sync_status = ? WHERE id = 'r10-d1-id'",
            [json.dumps({"op": "enable", "status": "pending_final_activation", "intended_active": 1, "attempts": 1, "in_progress": False})]
        ))
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user"), \
             patch("app.main.firebase_auth.revoke_refresh_tokens"), \
             patch("app.main._get_firestore_client", return_value=fs_both):
            res_deact = self.client.delete("/api/profiles/r10-d1-id")
            self.assertEqual(res_deact.status_code, 200)
        row_deact = asyncio.run(db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r10-d1-id'"))[0]
        self.assertEqual(row_deact["is_active"], 0)
        self.assertEqual(row_deact["auth_sync_status"], "synced")

        # 5. Trusted backend provisioning on /api/profiles/sync calls _provision_firestore_profile
        app.dependency_overrides.clear()
        with patch("firebase_admin.auth.verify_id_token", return_value={
            "uid": "fb-r10-prov", "email": "r10prov@kgkite.ac.in", "email_verified": True, "name": "R10 Prov"
        }), patch("app.main._provision_firestore_profile") as mock_prov:
            res_sync = self.client.post("/api/profiles/sync", json={"full_name": "R10 Prov"}, headers={"Authorization": "Bearer h.p.s"})
            self.assertEqual(res_sync.status_code, 200)
            mock_prov.assert_called_once()

    @patch.dict(os.environ, {"ENV": "production"})
    def test_round11_compensation_cas_race_and_firestore_provisioning_recovery(self):
        """Round 11: Compensation failure durability, overlapping deactivation CAS protection, and explicit Firestore provisioning recovery."""
        import asyncio
        from app.main import ACCOUNT_SYNC_RETRY_STATE, db_execute as real_db_execute

        async def seed():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r11-stu', 'fb-r11-uid', 'r11@kgkite.ac.in', 'R11 User', 'student', 0)")
            await db_execute("INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES ('r11-hist', 'r11-stu', 'c1', 1, 'returned', '2026-01-01T00:00:00Z')")
        asyncio.run(seed())
        ACCOUNT_SYNC_RETRY_STATE.clear()

        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
        }
        mock_fb_user = MagicMock()
        mock_fb_user.uid = "fb-r11-uid"

        mock_fs = MagicMock()
        mock_doc = MagicMock()
        mock_snap = MagicMock()
        mock_snap.exists = True
        mock_snap.to_dict.return_value = {
            "id": "r11-stu",
            "firebase_uid": "fb-r11-uid",
            "role": "student",
            "is_active": False,
        }
        mock_doc.get.return_value = mock_snap
        mock_fs.collection.return_value.document.return_value = mock_doc

        # 1. Stage 3 fails AND compensation fails -> pending_compensation persisted; retry prioritizes disabling
        async def fail_stage3(sql, params=None):
            if "SET is_active = 1" in sql and "auth_sync_status = 'synced'" in sql:
                raise RuntimeError("D1 Stage 3 error")
            return await real_db_execute(sql, params)

        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user"), \
             patch("app.main.firebase_auth.revoke_refresh_tokens", side_effect=RuntimeError("Revoke failed")), \
             patch("app.main._get_firestore_client", return_value=mock_fs), \
             patch("app.main.db_execute", side_effect=fail_stage3):
            res_comp_fail = self.client.put("/api/profiles/r11-stu", json={"is_active": True})
            self.assertEqual(res_comp_fail.status_code, 503)

        row_comp = asyncio.run(db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r11-stu'"))[0]
        self.assertEqual(row_comp["is_active"], 0)
        self.assertEqual(json.loads(row_comp["auth_sync_status"])["status"], "pending_compensation")

        # Retry prioritizes restoring inactive state (disabled=True, revoke_refresh_tokens, Firestore False)
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user") as mock_rec_upd, \
             patch("app.main.firebase_auth.revoke_refresh_tokens") as mock_rec_rev, \
             patch("app.main._get_firestore_client", return_value=mock_fs):
            res_comp_retry = self.client.post("/api/profiles/r11-stu/retry-sync")
            self.assertEqual(res_comp_retry.status_code, 200)
            self.assertFalse(res_comp_retry.json()["is_active"])
            mock_rec_upd.assert_called_once_with("fb-r11-uid", disabled=True)
            mock_rec_rev.assert_called_once_with("fb-r11-uid")

        # 2. Overlapping deactivation during Stage 2 of reactivation -> CAS rejects stale reactivation (409) and compensates
        async def simulate_concurrent_deactivation(sql, params=None):
            res = await real_db_execute(sql, params)
            if "WHERE id = ? AND is_active = 0 AND auth_sync_status = ?" in sql:
                # Simulate that an admin deactivated the account right before Stage 3 CAS ran
                await real_db_execute(
                    "UPDATE profiles SET is_active = 0, auth_sync_status = 'synced' WHERE id = 'r11-stu'"
                )
                # Return 0 affected rows as if the WHERE clause did not match
                class ZeroChanges:
                    changes = 0
                return ZeroChanges()
            return res

        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main.firebase_auth.get_user", return_value=mock_fb_user), \
             patch("app.main.firebase_auth.update_user") as mock_cas_upd, \
             patch("app.main.firebase_auth.revoke_refresh_tokens") as mock_cas_rev, \
             patch("app.main._get_firestore_client", return_value=mock_fs), \
             patch("app.main.db_execute", side_effect=simulate_concurrent_deactivation):
            res_cas = self.client.put("/api/profiles/r11-stu", json={"is_active": True})
            self.assertEqual(res_cas.status_code, 409)
            mock_cas_upd.assert_any_call("fb-r11-uid", disabled=True)
            mock_cas_rev.assert_called_once_with("fb-r11-uid")

        row_after_cas = asyncio.run(db_query("SELECT is_active FROM profiles WHERE id = 'r11-stu'"))[0]
        self.assertEqual(row_after_cas["is_active"], 0)

        # 3. Firestore provisioning failure during /api/profiles/sync is explicit (502) and recoverable via retry-sync
        app.dependency_overrides.clear()
        mock_fs_prov_fail = MagicMock()
        mock_fs_prov_fail.collection.return_value.document.return_value.create.side_effect = RuntimeError("Firestore write error")
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("firebase_admin.auth.verify_id_token", return_value={
                 "uid": "fb-r11-new", "email": "r11new@kgkite.ac.in", "email_verified": True, "name": "R11 New"
             }), \
             patch("app.main._get_firestore_client", return_value=mock_fs_prov_fail):
            res_prov_fail = self.client.post("/api/profiles/sync", json={"full_name": "R11 New"}, headers={"Authorization": "Bearer h.p.s"})
            self.assertEqual(res_prov_fail.status_code, 502)

        row_prov = asyncio.run(db_query("SELECT id, is_active, auth_sync_status FROM profiles WHERE firebase_uid = 'fb-r11-new'"))[0]
        self.assertEqual(row_prov["is_active"], 1)
        self.assertEqual(json.loads(row_prov["auth_sync_status"])["status"], "pending_firestore_provision")

        # Admin retries provisioning cleanly
        app.dependency_overrides[get_current_user] = lambda: {
            "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
        }
        mock_fs_prov_ok = MagicMock()
        with patch("app.main.firebase_admin._apps", {"default": True}), \
             patch("app.main._get_firestore_client", return_value=mock_fs_prov_ok):
            res_prov_retry = self.client.post(f"/api/profiles/{row_prov['id']}/retry-sync")
            self.assertEqual(res_prov_retry.status_code, 200)
            mock_fs_prov_ok.collection.return_value.document.return_value.create.assert_called_once()

    @patch.dict(os.environ, {"ENV": "production"})
    def test_round11_1_genuine_overlapping_concurrency_races(self):
        """Round 11.1: Genuine interleaved async barrier tests for reactivation vs deactivation, dual reactivation, and retry-sync races."""
        import asyncio
        import httpx
        from app.main import ACCOUNT_SYNC_RETRY_STATE

        async def run_races():
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r11_1-stu', 'fb-r11_1', 'r11_1@kgkite.ac.in', 'R11.1 Stu', 'student', 0)")
            await db_execute("INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES ('r11_1-h', 'r11_1-stu', 'c1', 1, 'returned', '2026-01-01T00:00:00Z')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r11_1-dual', 'fb-r11_1-d', 'r11_1d@kgkite.ac.in', 'R11.1 Dual', 'student', 0)")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES ('r11_1-ret', 'fb-r11_1-r', 'r11_1r@kgkite.ac.in', 'R11.1 Ret', 'student', 0)")
            await db_execute("INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES ('r11_1-rh', 'r11_1-ret', 'c1', 1, 'returned', '2026-01-01T00:00:00Z')")
            ACCOUNT_SYNC_RETRY_STATE.clear()

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            # Track real external states mutated by mocked Firebase Auth & Firestore
            fb_disabled_state = {"fb-r11_1": True, "fb-r11_1-d": True, "fb-r11_1-r": True}
            fs_active_state = {"fb-r11_1": False, "fb-r11_1-d": False, "fb-r11_1-r": False}

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            # Race 1: Reactivation begins, pauses in Stage 2; Deactivation completes; Reactivation resumes and finishes last
            r1_in_stage2 = asyncio.Event()
            allow_r1_finish = asyncio.Event()
            r1_paused_once = {"done": False}

            def make_fs_client():
                mock_fs = MagicMock()
                def _doc(doc_id):
                    d = MagicMock()
                    uid_to_d1 = {"fb-r11_1": "r11_1-stu", "fb-r11_1-d": "r11_1-dual", "fb-r11_1-r": "r11_1-ret"}
                    snap = MagicMock()
                    snap.exists = doc_id in fs_active_state
                    snap.to_dict.return_value = {
                        "id": uid_to_d1.get(doc_id, doc_id.removeprefix("fb-")),
                        "firebase_uid": doc_id,
                        "role": "student",
                        "is_active": bool(fs_active_state.get(doc_id, False)),
                    } if snap.exists else None
                    d.get.return_value = snap
                    def _upd(payload):
                        fs_active_state[doc_id] = payload["is_active"]
                    d.update.side_effect = _upd
                    return d
                mock_fs.collection.return_value.document.side_effect = _doc
                return mock_fs

            def fb_update_race1(uid, disabled=False):
                fb_disabled_state[uid] = disabled
                if uid == "fb-r11_1" and disabled is False and not r1_paused_once["done"]:
                    r1_paused_once["done"] = True
                    r1_in_stage2.set()

            from app.main import sync_firestore_profile_status as real_sync_fs
            async def paused_sync_fs(target_profile, is_active):
                res = await real_sync_fs(target_profile, is_active)
                if target_profile.get("id") == "r11_1-stu" and is_active is True:
                    r1_in_stage2.set()
                    await allow_r1_finish.wait()
                return res

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user", side_effect=fb_update_race1), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs_client), \
                     patch("app.main.sync_firestore_profile_status", side_effect=paused_sync_fs):

                    task_react = asyncio.create_task(ac.put("/api/profiles/r11_1-stu", json={"is_active": True}))
                    await r1_in_stage2.wait()

                    # Deactivation starts and completes while reactivation is paused in Stage 2
                    res_deact = await ac.delete("/api/profiles/r11_1-stu")
                    self.assertEqual(res_deact.status_code, 200)

                    # Allow stale reactivation to resume and attempt finalization
                    allow_r1_finish.set()
                    res_react = await task_react
                    self.assertEqual(res_react.status_code, 409)

                row_r1 = (await db_query("SELECT is_active FROM profiles WHERE id = 'r11_1-stu'"))[0]
                self.assertEqual(row_r1["is_active"], 0)
                self.assertTrue(fb_disabled_state["fb-r11_1"])
                self.assertFalse(fs_active_state["fb-r11_1"])

                # Race 2: Two simultaneous reactivations -> only latest op_id wins, stale returns 409
                dual_in_stage2 = asyncio.Event()
                allow_dual1_finish = asyncio.Event()
                dual_paused_once = {"done": False}

                async def paused_dual_fs(target_profile, is_active):
                    res = await real_sync_fs(target_profile, is_active)
                    if target_profile.get("id") == "r11_1-dual" and is_active is True and not dual_paused_once["done"]:
                        dual_paused_once["done"] = True
                        dual_in_stage2.set()
                        await allow_dual1_finish.wait()
                    return res

                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled_state.__setitem__(uid, disabled)), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs_client), \
                     patch("app.main.sync_firestore_profile_status", side_effect=paused_dual_fs):

                    t_d1 = asyncio.create_task(ac.put("/api/profiles/r11_1-dual", json={"is_active": True}))
                    await dual_in_stage2.wait()
                    res_d2 = await ac.put("/api/profiles/r11_1-dual", json={"is_active": True})
                    self.assertEqual(res_d2.status_code, 200)
                    allow_dual1_finish.set()
                    res_d1 = await t_d1
                    self.assertEqual(res_d1.status_code, 409)

                row_dual = (await db_query("SELECT is_active FROM profiles WHERE id = 'r11_1-dual'"))[0]
                self.assertEqual(row_dual["is_active"], 1)
                self.assertFalse(fb_disabled_state["fb-r11_1-d"])
                self.assertTrue(fs_active_state["fb-r11_1-d"])

                # Race 3: retry_profile_auth_sync() paused in Stage 2 while Admin deactivates concurrently
                await db_execute(
                    "UPDATE profiles SET is_active = 0, auth_sync_status = ? WHERE id = 'r11_1-ret'",
                    [json.dumps({"op": "enable", "op_id": "seed-op", "status": "pending_final_activation", "intended_active": 1, "attempts": 1, "in_progress": False})]
                )
                ret_in_stage2 = asyncio.Event()
                allow_ret_finish = asyncio.Event()

                async def paused_ret_fs(target_profile, is_active):
                    res = await real_sync_fs(target_profile, is_active)
                    if target_profile.get("id") == "r11_1-ret" and is_active is True:
                        ret_in_stage2.set()
                        await allow_ret_finish.wait()
                    return res

                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled_state.__setitem__(uid, disabled)), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs_client), \
                     patch("app.main.sync_firestore_profile_status", side_effect=paused_ret_fs):

                    t_ret = asyncio.create_task(ac.post("/api/profiles/r11_1-ret/retry-sync"))
                    await ret_in_stage2.wait()
                    res_ret_deact = await ac.delete("/api/profiles/r11_1-ret")
                    self.assertEqual(res_ret_deact.status_code, 200)
                    allow_ret_finish.set()
                    res_ret = await t_ret
                    self.assertEqual(res_ret.status_code, 409)

                row_ret = (await db_query("SELECT is_active FROM profiles WHERE id = 'r11_1-ret'"))[0]
                self.assertEqual(row_ret["is_active"], 0)
                self.assertTrue(fb_disabled_state["fb-r11_1-r"])
                self.assertFalse(fs_active_state["fb-r11_1-r"])

        asyncio.run(run_races())

    @patch.dict(os.environ, {"ENV": "production"})
    def test_round11_2_reverse_order_fencing_and_failure_races(self):
        """Round 11.2: Tests A, C, D, E - older deactivation vs newer reactivation, dual deactivation, retry-sync vs reactivation, and failure fencing."""
        import asyncio
        import httpx
        from app.main import ACCOUNT_SYNC_RETRY_STATE, sync_firestore_profile_status as real_sync_fs

        async def run_reverse_races():
            for pid, uid in (("r11_2-a", "fb-r11_2-a"), ("r11_2-c", "fb-r11_2-c"), ("r11_2-d", "fb-r11_2-d"), ("r11_2-e", "fb-r11_2-e")):
                await db_execute(
                    "INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES (?, ?, ?, ?, 'student', 1)",
                    [pid, uid, f"{pid}@kgkite.ac.in", pid],
                )
                await db_execute(
                    "INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES (?, ?, 'c1', 1, 'returned', '2026-01-01T00:00:00Z')",
                    [f"{pid}-h", pid],
                )
            ACCOUNT_SYNC_RETRY_STATE.clear()
            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            fb_disabled = {"fb-r11_2-a": False, "fb-r11_2-c": False, "fb-r11_2-d": False, "fb-r11_2-e": False}
            fs_active = {"fb-r11_2-a": True, "fb-r11_2-c": True, "fb-r11_2-d": True, "fb-r11_2-e": True}

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            def make_fs_client():
                mock_fs = MagicMock()
                def _doc(doc_id):
                    d = MagicMock()
                    snap = MagicMock()
                    snap.exists = doc_id in fs_active
                    snap.to_dict.return_value = {
                        "id": doc_id.removeprefix("fb-"),
                        "firebase_uid": doc_id,
                        "role": "student",
                        "is_active": bool(fs_active.get(doc_id, False)),
                    } if snap.exists else None
                    d.get.return_value = snap
                    d.update.side_effect = lambda payload: fs_active.__setitem__(doc_id, payload["is_active"])
                    return d
                mock_fs.collection.return_value.document.side_effect = _doc
                return mock_fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                # Test A: Older deactivation paused after Firestore deactivation; newer reactivation completes; older deactivation resumes
                a_paused = asyncio.Event()
                a_resume = asyncio.Event()
                a_paused_once = {"done": False}
                a_disabled_calls_after_react = {"count": 0}
                a_react_done = {"done": False}

                async def paused_a_fs(target_profile, is_active):
                    res = await real_sync_fs(target_profile, is_active)
                    if target_profile.get("id") == "r11_2-a" and is_active is False and not a_paused_once["done"]:
                        a_paused_once["done"] = True
                        a_paused.set()
                        await a_resume.wait()
                    return res

                def fb_upd_a(uid, disabled=False):
                    if uid == "fb-r11_2-a" and disabled is True and a_react_done["done"]:
                        a_disabled_calls_after_react["count"] += 1
                    fb_disabled[uid] = disabled

                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user", side_effect=fb_upd_a), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs_client), \
                     patch("app.main.sync_firestore_profile_status", side_effect=paused_a_fs):

                    t_deact_a = asyncio.create_task(ac.delete("/api/profiles/r11_2-a"))
                    await a_paused.wait()

                    # Newer reactivation starts and finishes while older deactivation is paused
                    res_react_a = await ac.put("/api/profiles/r11_2-a", json={"is_active": True})
                    self.assertEqual(res_react_a.status_code, 200)
                    a_react_done["done"] = True

                    a_resume.set()
                    res_deact_a = await t_deact_a
                    self.assertEqual(res_deact_a.status_code, 409)

                self.assertEqual(a_disabled_calls_after_react["count"], 0)
                row_a = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r11_2-a'"))[0]
                self.assertEqual(row_a["is_active"], 1)
                self.assertEqual(row_a["auth_sync_status"], "synced")
                self.assertFalse(fb_disabled["fb-r11_2-a"])
                self.assertTrue(fs_active["fb-r11_2-a"])

                # Test C: Two simultaneous deactivations -> only latest finalizes, stale gets 409
                c_paused = asyncio.Event()
                c_resume = asyncio.Event()
                c_paused_once = {"done": False}

                async def paused_c_fs(target_profile, is_active):
                    res = await real_sync_fs(target_profile, is_active)
                    if target_profile.get("id") == "r11_2-c" and not c_paused_once["done"]:
                        c_paused_once["done"] = True
                        c_paused.set()
                        await c_resume.wait()
                    return res

                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled.__setitem__(uid, disabled)), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs_client), \
                     patch("app.main.sync_firestore_profile_status", side_effect=paused_c_fs):

                    t_c1 = asyncio.create_task(ac.delete("/api/profiles/r11_2-c"))
                    await c_paused.wait()
                    res_c2 = await ac.put("/api/profiles/r11_2-c", json={"is_active": False})
                    self.assertEqual(res_c2.status_code, 200)
                    c_resume.set()
                    res_c1 = await t_c1
                    self.assertEqual(res_c1.status_code, 409)

                row_c = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r11_2-c'"))[0]
                self.assertEqual(row_c["is_active"], 0)
                self.assertEqual(row_c["auth_sync_status"], "synced")
                self.assertTrue(fb_disabled["fb-r11_2-c"])
                self.assertFalse(fs_active["fb-r11_2-c"])

                # Test D: retry-sync (pending_disabled) paused while newer reactivation completes
                await db_execute(
                    "UPDATE profiles SET is_active = 0, auth_sync_status = ? WHERE id = 'r11_2-d'",
                    [json.dumps({"op": "disable", "op_id": "d-seed", "status": "pending_disabled", "intended_active": 0, "attempts": 1, "in_progress": False})],
                )
                d_paused = asyncio.Event()
                d_resume = asyncio.Event()
                d_paused_once = {"done": False}

                async def paused_d_fs(target_profile, is_active):
                    res = await real_sync_fs(target_profile, is_active)
                    if target_profile.get("id") == "r11_2-d" and is_active is False and not d_paused_once["done"]:
                        d_paused_once["done"] = True
                        d_paused.set()
                        await d_resume.wait()
                    return res

                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled.__setitem__(uid, disabled)), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs_client), \
                     patch("app.main.sync_firestore_profile_status", side_effect=paused_d_fs):

                    t_ret_d = asyncio.create_task(ac.post("/api/profiles/r11_2-d/retry-sync"))
                    await d_paused.wait()
                    res_react_d = await ac.put("/api/profiles/r11_2-d", json={"is_active": True})
                    self.assertEqual(res_react_d.status_code, 200)
                    d_resume.set()
                    res_ret_d = await t_ret_d
                    self.assertEqual(res_ret_d.status_code, 409)

                row_d = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r11_2-d'"))[0]
                self.assertEqual(row_d["is_active"], 1)
                self.assertEqual(row_d["auth_sync_status"], "synced")
                self.assertFalse(fb_disabled["fb-r11_2-d"])
                self.assertTrue(fs_active["fb-r11_2-d"])

                # Test E: Failure during external sync while newer operation starts -> stale failure cannot overwrite newer op
                e_paused = asyncio.Event()
                e_resume = asyncio.Event()
                e_fail_once = {"done": False}

                async def failing_e_fs(target_profile, is_active):
                    if target_profile.get("id") == "r11_2-e" and is_active is False and not e_fail_once["done"]:
                        e_fail_once["done"] = True
                        e_paused.set()
                        await e_resume.wait()
                        raise RuntimeError("Firestore transient error")
                    return await real_sync_fs(target_profile, is_active)

                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled.__setitem__(uid, disabled)), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs_client), \
                     patch("app.main.sync_firestore_profile_status", side_effect=failing_e_fs):

                    t_e_fail = asyncio.create_task(ac.delete("/api/profiles/r11_2-e"))
                    await e_paused.wait()
                    res_e_react = await ac.put("/api/profiles/r11_2-e", json={"is_active": True})
                    self.assertEqual(res_e_react.status_code, 200)
                    e_resume.set()
                    res_e_fail = await t_e_fail
                    self.assertEqual(res_e_fail.status_code, 409)

                row_e = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r11_2-e'"))[0]
                self.assertEqual(row_e["is_active"], 1)
                self.assertEqual(row_e["auth_sync_status"], "synced")
                self.assertFalse(fb_disabled["fb-r11_2-e"])
                self.assertTrue(fs_active["fb-r11_2-e"])

        asyncio.run(run_reverse_races())

    @patch.dict(os.environ, {"ENV": "production"})
    def test_round11_3_reconciliation_and_compensation_concurrency_races(self):
        """Round 11.3: Tests A-E for bounded op-aware reconciliation and CAS-fenced compensation."""
        import asyncio
        import httpx
        from app.main import (
            ACCOUNT_SYNC_RETRY_STATE,
            _compensate_failed_reactivation,
            _reconcile_external_to_latest_d1,
            db_execute as real_db_execute,
            sync_firestore_profile_status as real_sync_fs,
        )

        async def run_r11_3():
            for pid, uid, active in (
                ("r11_3-a", "fb-r11_3-a", 0),
                ("r11_3-b", "fb-r11_3-b", 1),
                ("r11_3-c", "fb-r11_3-c", 0),
                ("r11_3-d", "fb-r11_3-d", 0),
                ("r11_3-e", "fb-r11_3-e", 0),
            ):
                await db_execute(
                    "INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active) VALUES (?, ?, ?, ?, 'student', ?)",
                    [pid, uid, f"{pid}@kgkite.ac.in", pid, active],
                )
                await db_execute(
                    "INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at) VALUES (?, ?, 'c1', 1, 'returned', '2026-01-01T00:00:00Z')",
                    [f"{pid}-h", pid],
                )
            ACCOUNT_SYNC_RETRY_STATE.clear()
            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            fb_disabled = {f"fb-r11_3-{k}": (k != "b") for k in ("a", "b", "c", "d", "e")}
            fs_active = {f"fb-r11_3-{k}": (k == "b") for k in ("a", "b", "c", "d", "e")}

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            def make_fs_client():
                mock_fs = MagicMock()
                def _doc(doc_id):
                    d = MagicMock()
                    snap = MagicMock()
                    snap.exists = doc_id in fs_active
                    snap.to_dict.return_value = {
                        "id": doc_id.removeprefix("fb-"),
                        "firebase_uid": doc_id,
                        "role": "student",
                        "is_active": bool(fs_active.get(doc_id, False)),
                    } if snap.exists else None
                    d.get.return_value = snap
                    d.update.side_effect = lambda payload: fs_active.__setitem__(doc_id, payload["is_active"])
                    return d
                mock_fs.collection.return_value.document.side_effect = _doc
                return mock_fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                # Test A: Reconciliation (on inactive D1) vs newer reactivation
                a_prof = (await db_query("SELECT * FROM profiles WHERE id = 'r11_3-a'"))[0]
                a_paused = asyncio.Event()
                a_resume = asyncio.Event()
                a_paused_once = {"done": False}

                async def paused_fs_a(target_profile, is_active):
                    if target_profile.get("id") == "r11_3-a" and is_active is False and not a_paused_once["done"]:
                        a_paused_once["done"] = True
                        a_paused.set()
                        await a_resume.wait()
                    return await real_sync_fs(target_profile, is_active)

                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled.__setitem__(uid, disabled)), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs_client), \
                     patch("app.main.sync_firestore_profile_status", side_effect=paused_fs_a):

                    t_rec_a = asyncio.create_task(_reconcile_external_to_latest_d1("r11_3-a", a_prof, "fb-r11_3-a"))
                    await a_paused.wait()
                    res_react_a = await ac.put("/api/profiles/r11_3-a", json={"is_active": True})
                    self.assertEqual(res_react_a.status_code, 200)
                    a_resume.set()
                    await t_rec_a

                row_a = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r11_3-a'"))[0]
                self.assertEqual(row_a["is_active"], 1)
                self.assertEqual(row_a["auth_sync_status"], "synced")
                self.assertFalse(fb_disabled["fb-r11_3-a"])
                self.assertTrue(fs_active["fb-r11_3-a"])

                # Test B: Reconciliation (on active D1) vs newer deactivation
                b_prof = (await db_query("SELECT * FROM profiles WHERE id = 'r11_3-b'"))[0]
                b_paused = asyncio.Event()
                b_resume = asyncio.Event()
                b_paused_once = {"done": False}

                async def paused_fs_b(target_profile, is_active):
                    if target_profile.get("id") == "r11_3-b" and is_active is True and not b_paused_once["done"]:
                        b_paused_once["done"] = True
                        b_paused.set()
                        await b_resume.wait()
                    return await real_sync_fs(target_profile, is_active)

                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled.__setitem__(uid, disabled)), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs_client), \
                     patch("app.main.sync_firestore_profile_status", side_effect=paused_fs_b):

                    t_rec_b = asyncio.create_task(_reconcile_external_to_latest_d1("r11_3-b", b_prof, "fb-r11_3-b"))
                    await b_paused.wait()
                    res_deact_b = await ac.delete("/api/profiles/r11_3-b")
                    self.assertEqual(res_deact_b.status_code, 200)
                    b_resume.set()
                    await t_rec_b

                row_b = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r11_3-b'"))[0]
                self.assertEqual(row_b["is_active"], 0)
                self.assertEqual(row_b["auth_sync_status"], "synced")
                self.assertTrue(fb_disabled["fb-r11_3-b"])
                self.assertFalse(fs_active["fb-r11_3-b"])

                # Test C: Compensation (after Stage 3 failure) vs newer reactivation
                c_paused = asyncio.Event()
                c_resume = asyncio.Event()
                c_fail_once = {"done": False}

                async def stage3_fail_c(sql, params=None):
                    if "SET is_active = 1" in sql and "auth_sync_status = 'synced'" in sql and params and params[0] == "r11_3-c" and not c_fail_once["done"]:
                        c_fail_once["done"] = True
                        raise RuntimeError("Stage 3 transient D1 error")
                    return await real_db_execute(sql, params)

                real_comp = _compensate_failed_reactivation
                async def paused_comp_c(target_profile, expected_orig_op_id=None, attempt_num=1):
                    if target_profile.get("id") == "r11_3-c":
                        c_paused.set()
                        await c_resume.wait()
                    return await real_comp(target_profile, expected_orig_op_id=expected_orig_op_id, attempt_num=attempt_num)

                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled.__setitem__(uid, disabled)), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs_client), \
                     patch("app.main.db_execute", side_effect=stage3_fail_c), \
                     patch("app.main._compensate_failed_reactivation", side_effect=paused_comp_c):

                    t_react_c1 = asyncio.create_task(ac.put("/api/profiles/r11_3-c", json={"is_active": True}))
                    await c_paused.wait()
                    res_react_c2 = await ac.put("/api/profiles/r11_3-c", json={"is_active": True})
                    self.assertEqual(res_react_c2.status_code, 200)
                    c_resume.set()
                    res_react_c1 = await t_react_c1
                    self.assertEqual(res_react_c1.status_code, 503)

                row_c = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r11_3-c'"))[0]
                self.assertEqual(row_c["is_active"], 1)
                self.assertEqual(row_c["auth_sync_status"], "synced")
                self.assertFalse(fb_disabled["fb-r11_3-c"])
                self.assertTrue(fs_active["fb-r11_3-c"])

                # Test D: Compensation vs newer deactivation -> newer deactivation remains authoritative
                d_paused = asyncio.Event()
                d_resume = asyncio.Event()
                await db_execute(
                    "UPDATE profiles SET is_active = 0, auth_sync_status = ? WHERE id = 'r11_3-d'",
                    [json.dumps({"op": "enable", "op_id": "orig-d", "status": "pending_final_activation"}, separators=(",", ":"))],
                )
                d_prof = (await db_query("SELECT * FROM profiles WHERE id = 'r11_3-d'"))[0]

                async def paused_fs_d(target_profile, is_active):
                    if target_profile.get("id") == "r11_3-d" and is_active is False:
                        d_paused.set()
                        await d_resume.wait()
                    return await real_sync_fs(target_profile, is_active)

                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled.__setitem__(uid, disabled)), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs_client):

                    with patch("app.main.sync_firestore_profile_status", side_effect=paused_fs_d):
                        t_comp_d = asyncio.create_task(_compensate_failed_reactivation(d_prof, expected_orig_op_id="orig-d"))
                        await d_paused.wait()
                    res_deact_d = await ac.delete("/api/profiles/r11_3-d")
                    self.assertEqual(res_deact_d.status_code, 200)
                    d_resume.set()
                    await t_comp_d

                row_d = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r11_3-d'"))[0]
                self.assertEqual(row_d["is_active"], 0)
                self.assertEqual(row_d["auth_sync_status"], "synced")
                self.assertTrue(fb_disabled["fb-r11_3-d"])
                self.assertFalse(fs_active["fb-r11_3-d"])

                # Test E: External compensation failure while newer operation starts -> cannot overwrite newer op; non-raced failure persists durable state
                e_paused = asyncio.Event()
                e_resume = asyncio.Event()
                await db_execute(
                    "UPDATE profiles SET is_active = 0, auth_sync_status = ? WHERE id = 'r11_3-e'",
                    [json.dumps({"op": "enable", "op_id": "orig-e", "status": "pending_final_activation"}, separators=(",", ":"))],
                )
                e_prof = (await db_query("SELECT * FROM profiles WHERE id = 'r11_3-e'"))[0]

                async def failing_fs_e(target_profile, is_active):
                    if target_profile.get("id") == "r11_3-e" and is_active is False:
                        e_paused.set()
                        await e_resume.wait()
                        raise RuntimeError("Firestore error during compensation")
                    return await real_sync_fs(target_profile, is_active)

                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled.__setitem__(uid, disabled)), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs_client):

                    with patch("app.main.sync_firestore_profile_status", side_effect=failing_fs_e):
                        t_comp_e = asyncio.create_task(_compensate_failed_reactivation(e_prof, expected_orig_op_id="orig-e"))
                        await e_paused.wait()
                    res_react_e = await ac.put("/api/profiles/r11_3-e", json={"is_active": True})
                    self.assertEqual(res_react_e.status_code, 200)
                    e_resume.set()
                    await t_comp_e

                row_e = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r11_3-e'"))[0]
                self.assertEqual(row_e["is_active"], 1)
                self.assertEqual(row_e["auth_sync_status"], "synced")
                self.assertFalse(fb_disabled["fb-r11_3-e"])
                self.assertTrue(fs_active["fb-r11_3-e"])

        asyncio.run(asyncio.wait_for(run_r11_3(), timeout=5.0))

    @patch.dict(os.environ, {"ENV": "production"})
    def test_round11_4_reconciliation_retry_exhaustion(self):
        """Round 11.4: Reconciliation pass exhaustion durability, newer-op ownership preservation, retry recovery, external failure, and no false success."""
        import asyncio
        import httpx
        from app.main import (
            ACCOUNT_SYNC_RETRY_STATE,
            _reconcile_external_to_latest_d1,
            sync_firestore_profile_status as real_sync_fs,
        )

        async def run_r11_4():
            ACCOUNT_SYNC_RETRY_STATE.clear()
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('r11_4-a', 'fb-r11_4-a', 'r11_4a@kgkite.ac.in', 'R11.4 A', 'student', 0, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('r11_4-b', 'fb-r11_4-b', 'r11_4b@kgkite.ac.in', 'R11.4 B', 'student', 0, 'synced')")
            await db_execute("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, auth_sync_status) VALUES ('r11_4-d', 'fb-r11_4-d', 'r11_4d@kgkite.ac.in', 'R11.4 D', 'student', 0, 'synced')")

            app.dependency_overrides[get_current_user] = lambda: {
                "uid": "usr-admin-real", "firebase_uid": "fb-admin", "email": "admin@kgkite.ac.in", "role": "admin"
            }

            fb_disabled = {"fb-r11_4-a": True, "fb-r11_4-b": True, "fb-r11_4-d": True}
            fs_active = {"fb-r11_4-a": False, "fb-r11_4-b": False, "fb-r11_4-d": False}

            def make_fb_user(uid):
                u = MagicMock()
                u.uid = uid
                return u

            def make_fs_client():
                fs = MagicMock()
                def doc_fn(doc_id):
                    doc = MagicMock()
                    snap = MagicMock()
                    snap.exists = True
                    snap.to_dict.return_value = {
                        "id": doc_id.removeprefix("fb-"),
                        "firebase_uid": doc_id,
                        "role": "student",
                        "is_active": bool(fs_active.get(doc_id, False)),
                    }
                    doc.get.return_value = snap
                    doc.set.side_effect = lambda data, merge=True: fs_active.__setitem__(doc_id, data.get("is_active"))
                    doc.update.side_effect = lambda data: fs_active.__setitem__(doc_id, data.get("is_active"))
                    return doc
                fs.collection.return_value.document.side_effect = doc_fn
                return fs

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                with patch("app.main.firebase_admin._apps", {"default": True}), \
                     patch("app.main.firebase_auth.get_user", side_effect=make_fb_user), \
                     patch("app.main.firebase_auth.update_user", side_effect=lambda uid, disabled=False: fb_disabled.__setitem__(uid, disabled)), \
                     patch("app.main.firebase_auth.revoke_refresh_tokens"), \
                     patch("app.main._get_firestore_client", side_effect=make_fs_client):

                    # Test A & Test E: Force D1 state changes during all 3 passes -> returns False (no false success) and records pending_reconcile
                    a_prof = (await db_query("SELECT * FROM profiles WHERE id = 'r11_4-a'"))[0]
                    pass_counter_a = {"n": 0}

                    async def contend_all_passes_a(target_profile, is_active):
                        await real_sync_fs(target_profile, is_active)
                        pass_counter_a["n"] += 1
                        new_active = pass_counter_a["n"] % 2
                        await db_execute(
                            "UPDATE profiles SET is_active = ?, auth_sync_status = 'synced' WHERE id = 'r11_4-a'",
                            [new_active],
                        )

                    with patch("app.main.sync_firestore_profile_status", side_effect=contend_all_passes_a):
                        converged_a = await _reconcile_external_to_latest_d1("r11_4-a", a_prof, "fb-r11_4-a", max_passes=3)

                    self.assertIs(converged_a, False)
                    self.assertEqual(pass_counter_a["n"], 3)
                    row_a = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r11_4-a'"))[0]
                    state_a = json.loads(row_a["auth_sync_status"])
                    self.assertEqual(state_a["status"], "pending_reconcile")
                    self.assertEqual(state_a["op"], "reconcile")
                    self.assertTrue(state_a["op_id"])
                    self.assertEqual(state_a["intended_active"], row_a["is_active"])
                    self.assertEqual(state_a["attempts"], 1)
                    self.assertEqual(state_a["reason"], "reconciliation_exhausted_contention")
                    self.assertTrue(state_a["ts"])

                    # Test C: Retry recovery on pending_reconcile -> converges D1, Firebase Auth, and Firestore
                    # Simulate external drift before retry
                    fb_disabled["fb-r11_4-a"] = True
                    fs_active["fb-r11_4-a"] = False
                    res_retry_a = await ac.post("/api/profiles/r11_4-a/retry-sync")
                    self.assertEqual(res_retry_a.status_code, 200)
                    row_a_after = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r11_4-a'"))[0]
                    self.assertEqual(row_a_after["is_active"], 1)
                    self.assertEqual(row_a_after["auth_sync_status"], "synced")
                    self.assertFalse(fb_disabled["fb-r11_4-a"])
                    self.assertTrue(fs_active["fb-r11_4-a"])

                    # Test B: Exhaust reconciliation while a newer operation takes ownership (in_progress) -> older reconciliation cannot overwrite it
                    b_prof = (await db_query("SELECT * FROM profiles WHERE id = 'r11_4-b'"))[0]
                    pass_counter_b = {"n": 0}
                    b_newer_started = asyncio.Event()
                    b_newer_resume = asyncio.Event()

                    async def contend_then_newer_takes_over(target_profile, is_active):
                        pass_counter_b["n"] += 1
                        if pass_counter_b["n"] <= 3:
                            await real_sync_fs(target_profile, is_active)
                            if pass_counter_b["n"] < 3:
                                await db_execute(
                                    "UPDATE profiles SET is_active = ?, auth_sync_status = 'synced' WHERE id = 'r11_4-b'",
                                    [pass_counter_b["n"] % 2],
                                )
                            else:
                                # On pass 3, signal newer operation to take ownership while reconciliation is still in flight
                                b_newer_started.set()
                                await asyncio.sleep(0.05)
                        else:
                            # Newer operation's Firestore call pauses until reconciliation finishes
                            await b_newer_resume.wait()
                            await real_sync_fs(target_profile, is_active)

                    async def run_newer_op_b():
                        await b_newer_started.wait()
                        return await ac.put("/api/profiles/r11_4-b", json={"is_active": True})

                    with patch("app.main.sync_firestore_profile_status", side_effect=contend_then_newer_takes_over):
                        t_rec_b = asyncio.create_task(_reconcile_external_to_latest_d1("r11_4-b", b_prof, "fb-r11_4-b", max_passes=3))
                        t_new_b = asyncio.create_task(run_newer_op_b())
                        converged_b = await t_rec_b
                        self.assertIs(converged_b, False)
                        # Newer operation should still own auth_sync_status (not overwritten with pending_reconcile)
                        row_b_mid = (await db_query("SELECT auth_sync_status FROM profiles WHERE id = 'r11_4-b'"))[0]
                        mid_state = json.loads(row_b_mid["auth_sync_status"])
                        self.assertEqual(mid_state["op"], "enable")
                        self.assertNotEqual(mid_state["status"], "pending_reconcile")
                        b_newer_resume.set()
                        res_new_b = await t_new_b

                    self.assertEqual(res_new_b.status_code, 200)
                    row_b_end = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r11_4-b'"))[0]
                    self.assertEqual(row_b_end["is_active"], 1)
                    self.assertEqual(row_b_end["auth_sync_status"], "synced")
                    self.assertFalse(fb_disabled["fb-r11_4-b"])
                    self.assertTrue(fs_active["fb-r11_4-b"])

                    # Test D & Test E: External failure during reconciliation -> returns False, persists pending_reconcile, retry recovers
                    d_prof = (await db_query("SELECT * FROM profiles WHERE id = 'r11_4-d'"))[0]
                    with patch("app.main.sync_firestore_profile_status", side_effect=RuntimeError("Firestore outage")):
                        converged_d = await _reconcile_external_to_latest_d1("r11_4-d", d_prof, "fb-r11_4-d", max_passes=3)

                    self.assertIs(converged_d, False)
                    row_d = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r11_4-d'"))[0]
                    state_d = json.loads(row_d["auth_sync_status"])
                    self.assertEqual(state_d["status"], "pending_reconcile")
                    self.assertEqual(state_d["err"], "RuntimeError")
                    self.assertEqual(state_d["reason"], "external_sync_failure")
                    self.assertEqual(state_d["intended_active"], 0)

                    res_retry_d = await ac.post("/api/profiles/r11_4-d/retry-sync")
                    self.assertEqual(res_retry_d.status_code, 200)
                    row_d_after = (await db_query("SELECT is_active, auth_sync_status FROM profiles WHERE id = 'r11_4-d'"))[0]
                    self.assertEqual(row_d_after["is_active"], 0)
                    self.assertEqual(row_d_after["auth_sync_status"], "synced")
                    self.assertTrue(fb_disabled["fb-r11_4-d"])
                    self.assertFalse(fs_active["fb-r11_4-d"])

        asyncio.run(asyncio.wait_for(run_r11_4(), timeout=5.0))

if __name__ == "__main__":
    unittest.main()


