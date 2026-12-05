import asyncio
import unittest

from app.main import db_execute, db_query
from app.tenant import DEFAULT_TENANT_ID, TenantScopedDB


class TestPhaseAR4Remediation(unittest.TestCase):
    def setUp(self):
        self.scoped = TenantScopedDB(DEFAULT_TENANT_ID, db_query, db_execute)

    def test_r4_01_negated_tenant_predicates_rejected(self):
        attacks = [
            ("SELECT * FROM components WHERE NOT (tenant_id = ?)", [DEFAULT_TENANT_ID]),
            ("SELECT * FROM components WHERE NOT (tenant_id = ? AND status = 'active')", [DEFAULT_TENANT_ID]),
            ("SELECT * FROM components WHERE ((NOT (tenant_id = ?)))", [DEFAULT_TENANT_ID]),
            ("SELECT * FROM components WHERE (tenant_id = ?) IS FALSE", [DEFAULT_TENANT_ID]),
            ("SELECT * FROM components WHERE (tenant_id = ?) IS NOT TRUE", [DEFAULT_TENANT_ID]),
            ("SELECT * FROM components WHERE tenant_id != ?", [DEFAULT_TENANT_ID]),
            ("SELECT * FROM components WHERE tenant_id <> ?", [DEFAULT_TENANT_ID]),
        ]
        for sql, params in attacks:
            with self.assertRaises(RuntimeError, msg=f"R4-01 bypass: {sql}"):
                asyncio.run(self.scoped.query(sql, params))

    def test_r4_02_case_coalesce_ifnull_bypasses_rejected(self):
        attacks = [
            ("SELECT * FROM components WHERE CASE WHEN 1=1 THEN 1 ELSE tenant_id = ? END", [DEFAULT_TENANT_ID]),
            ("SELECT * FROM components WHERE COALESCE(tenant_id = ?, 1)", [DEFAULT_TENANT_ID]),
            ("SELECT * FROM components WHERE IFNULL(tenant_id = ?, 1)", [DEFAULT_TENANT_ID]),
            ("SELECT * FROM components WHERE IIF(1=1, 1, tenant_id = ?)", [DEFAULT_TENANT_ID]),
        ]
        for sql, params in attacks:
            with self.assertRaises(RuntimeError, msg=f"R4-02 bypass: {sql}"):
                asyncio.run(self.scoped.query(sql, params))

    def test_r4_03_comma_joins_and_unscoped_explicit_joins_rejected(self):
        attacks = [
            ("SELECT * FROM components c, profiles p WHERE c.tenant_id = ?", [DEFAULT_TENANT_ID]),
            ("SELECT * FROM components c, profiles p WHERE c.tenant_id = ? AND p.tenant_id = ?", [DEFAULT_TENANT_ID, DEFAULT_TENANT_ID]),
            ("SELECT * FROM components c JOIN profiles p ON c.id = p.id WHERE c.tenant_id = ?", [DEFAULT_TENANT_ID]),
            ("SELECT * FROM components c LEFT JOIN profiles p ON c.id = p.id WHERE c.tenant_id = ?", [DEFAULT_TENANT_ID]),
            ("WITH cte AS (SELECT * FROM components) SELECT * FROM cte", []),
            ("WITH cte AS (SELECT * FROM components WHERE tenant_id = ?) SELECT * FROM cte JOIN profiles p ON cte.id = p.id", [DEFAULT_TENANT_ID]),
        ]
        for sql, params in attacks:
            with self.assertRaises(RuntimeError, msg=f"R4-03 bypass: {sql}"):
                asyncio.run(self.scoped.query(sql, params))

        # Valid explicit JOIN where joined table is scoped in ON
        rows = asyncio.run(
            self.scoped.query(
                "SELECT c.id FROM components c LEFT JOIN requests r ON r.component_id = c.id AND r.tenant_id = c.tenant_id WHERE c.tenant_id = ? LIMIT 1",
                [DEFAULT_TENANT_ID],
            )
        )
        self.assertIsInstance(rows, list)

    def test_r4_04_parameter_binding_mismatches_rejected(self):
        # Missing parameter
        with self.assertRaises(RuntimeError):
            asyncio.run(self.scoped.query("SELECT * FROM components WHERE tenant_id = ?", []))

        # Extra parameter
        with self.assertRaises(RuntimeError):
            asyncio.run(self.scoped.query("SELECT * FROM components WHERE tenant_id = ?", [DEFAULT_TENANT_ID, "extra"]))

        # Wrong tenant_id bound
        with self.assertRaises(RuntimeError):
            asyncio.run(self.scoped.query("SELECT * FROM components WHERE tenant_id = ?", ["tenant_beta"]))

        # Incorrectly ordered parameters
        with self.assertRaises(RuntimeError):
            asyncio.run(
                self.scoped.query(
                    "SELECT * FROM components WHERE tenant_id = ? AND id = ?",
                    ["comp-1", DEFAULT_TENANT_ID],
                )
            )

        # Multiple tenant predicates where one is mismatched
        with self.assertRaises(RuntimeError):
            asyncio.run(
                self.scoped.query(
                    "SELECT * FROM components WHERE tenant_id = ? AND id IN (SELECT component_id FROM requests WHERE tenant_id = ?)",
                    [DEFAULT_TENANT_ID, "tenant_beta"],
                )
            )

        # INSERT with wrong tenant_id parameter or hardcoded literal
        with self.assertRaises(RuntimeError):
            asyncio.run(
                self.scoped.execute(
                    "INSERT INTO components (id, tenant_id, name) VALUES (?, ?, ?)",
                    ["c1", "tenant_beta", "Sensor"],
                )
            )
        with self.assertRaises(RuntimeError):
            asyncio.run(
                self.scoped.execute(
                    "INSERT INTO components (id, tenant_id, name) VALUES (?, 'tenant_beta', ?)",
                    ["c1", "Sensor"],
                )
            )

    def test_r4_statement_shapes_and_legitimate_queries(self):
        # Unsupported or malformed SQL
        for bad_sql, params in (
            ("DROP TABLE components", []),
            ("ALTER TABLE components ADD COLUMN x TEXT", []),
            ("SELECT * FROM components WHERE tenant_id = ?; DELETE FROM components WHERE tenant_id = ?", [DEFAULT_TENANT_ID, DEFAULT_TENANT_ID]),
            ("UPDATE components SET name = ? FROM profiles WHERE components.tenant_id = ?", ["x", DEFAULT_TENANT_ID]),
            ("DELETE FROM components WHERE id = ?", ["c1"]),
            ("INSERT INTO components (id, tenant_id, name) SELECT id, ?, name FROM profiles", [DEFAULT_TENANT_ID]),
        ):
            with self.assertRaises(RuntimeError, msg=f"Should reject: {bad_sql}"):
                asyncio.run(self.scoped.query(bad_sql, params))

        # Legitimate complex query with OR inside ANDed group
        rows = asyncio.run(
            self.scoped.query(
                "SELECT id FROM components WHERE tenant_id = ? AND (category = ? OR category = ?) LIMIT 1",
                [DEFAULT_TENANT_ID, "Sensors", "General"],
            )
        )
        self.assertIsInstance(rows, list)
