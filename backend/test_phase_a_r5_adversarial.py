"""
Independent Adversarial Tests for Phase A R5-01 & R5-02 Remediation
and TenantScopedDB SQL Isolation (Isolated Two-Tenant SQLite DB).
"""
import asyncio
import sqlite3
import unittest
from typing import Any, Dict, List, Optional

from app.tenant import TenantScopedDB


class _ExecResult:
    def __init__(self, changes: int):
        self.changes = changes


class IsolatedTwoTenantSQLite:
    def __init__(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript(
            """
            CREATE TABLE components (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL,
                name TEXT NOT NULL,
                category TEXT NOT NULL
            );
            CREATE TABLE requests (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL,
                component_id TEXT NOT NULL,
                status TEXT NOT NULL
            );
            INSERT INTO components (id, tenant_id, name, category) VALUES
                ('c_a1', 'tenant_a', 'Resistor A1', 'Passive'),
                ('c_a2', 'tenant_a', 'Capacitor A2', 'Passive'),
                ('c_b1', 'tenant_b', 'Sensor B1', 'Sensor');
            INSERT INTO requests (id, tenant_id, component_id, status) VALUES
                ('r_a1', 'tenant_a', 'c_a1', 'pending'),
                ('r_b1', 'tenant_b', 'c_b1', 'pending');
            """
        )
        self.conn.commit()

    async def query(self, sql: str, params: Optional[list] = None) -> List[Dict[str, Any]]:
        cur = self.conn.execute(sql, params or [])
        return [dict(row) for row in cur.fetchall()]

    async def execute(self, sql: str, params: Optional[list] = None) -> _ExecResult:
        cur = self.conn.execute(sql, params or [])
        if cur.description is not None:
            cur.fetchall()
        self.conn.commit()
        return _ExecResult(cur.rowcount)

    def count_rows(self, table: str, tenant_id: Optional[str] = None) -> int:
        if tenant_id is None:
            row = self.conn.execute(f"SELECT COUNT(*) AS cnt FROM {table}").fetchone()
        else:
            row = self.conn.execute(f"SELECT COUNT(*) AS cnt FROM {table} WHERE tenant_id = ?", [tenant_id]).fetchone()
        return int(row["cnt"])


class TestPhaseAR5Adversarial(unittest.TestCase):
    def setUp(self):
        self.db = IsolatedTwoTenantSQLite()
        self.tdb_a = TenantScopedDB("tenant_a", self.db.query, self.db.execute)
        self.tdb_b = TenantScopedDB("tenant_b", self.db.query, self.db.execute)

    def tearDown(self):
        self.db.conn.close()

    # ------------------------------------------------------------------
    # R5-01: Multi-row INSERT VALUES
    # ------------------------------------------------------------------
    def test_multi_row_insert_same_tenant_succeeds(self):
        asyncio.run(
            self.tdb_a.execute(
                "INSERT INTO components (id, tenant_id, name, category) VALUES (?, ?, ?, ?), (?, ?, ?, ?)",
                ["c_a3", "tenant_a", "LED A3", "Opto", "c_a4", "tenant_a", "Diode A4", "Semi"],
            )
        )
        self.assertEqual(self.db.count_rows("components", "tenant_a"), 4)
        self.assertEqual(self.db.count_rows("components", "tenant_b"), 1)

    def test_multi_row_insert_returning_id_succeeds(self):
        asyncio.run(
            self.tdb_a.execute(
                "INSERT INTO components (id, tenant_id, name, category) VALUES (?, ?, ?, ?) RETURNING id",
                ["c_a5", "tenant_a", "Coil A5", "Passive"],
            )
        )
        self.assertEqual(self.db.count_rows("components", "tenant_a"), 3)

    def test_multi_row_insert_mixed_tenant_in_second_or_third_tuple_rejected_without_db_change(self):
        before_total = self.db.count_rows("components")
        with self.assertRaises(RuntimeError):
            asyncio.run(
                self.tdb_a.execute(
                    "INSERT INTO components (id, tenant_id, name, category) VALUES (?, ?, ?, ?), (?, ?, ?, ?)",
                    ["c_x1", "tenant_a", "Ok", "Cat", "c_x2", "tenant_b", "Evil", "Cat"],
                )
            )
        with self.assertRaises(RuntimeError):
            asyncio.run(
                self.tdb_a.execute(
                    "INSERT INTO components (id, tenant_id, name, category) VALUES (?, ?, ?, ?), (?, ?, ?, ?), (?, ?, ?, ?)",
                    [
                        "c_x1", "tenant_a", "Ok1", "Cat",
                        "c_x2", "tenant_a", "Ok2", "Cat",
                        "c_x3", "tenant_b", "Evil3", "Cat",
                    ],
                )
            )
        self.assertEqual(self.db.count_rows("components"), before_total)

    def test_multi_row_insert_literal_missing_extra_mismatched_params_rejected(self):
        before_total = self.db.count_rows("components")
        bad_calls = [
            # Literal tenant_id in 2nd tuple
            (
                "INSERT INTO components (id, tenant_id, name, category) VALUES (?, ?, ?, ?), ('c_x', 'tenant_a', 'N', 'C')",
                ["c_ok", "tenant_a", "Ok", "Cat"],
            ),
            # Missing value in 2nd tuple
            (
                "INSERT INTO components (id, tenant_id, name, category) VALUES (?, ?, ?, ?), (?, ?, ?)",
                ["c_ok", "tenant_a", "Ok", "Cat", "c_x", "tenant_a", "Bad"],
            ),
            # Extra value in 2nd tuple
            (
                "INSERT INTO components (id, tenant_id, name, category) VALUES (?, ?, ?, ?), (?, ?, ?, ?, ?)",
                ["c_ok", "tenant_a", "Ok", "Cat", "c_x", "tenant_a", "Bad", "Cat", "Extra"],
            ),
            # Mismatched param count
            (
                "INSERT INTO components (id, tenant_id, name, category) VALUES (?, ?, ?, ?), (?, ?, ?, ?)",
                ["c_ok", "tenant_a", "Ok", "Cat", "c_x", "tenant_a", "Bad"],
            ),
            # Trailing comma
            (
                "INSERT INTO components (id, tenant_id, name, category) VALUES (?, ?, ?, ?),",
                ["c_ok", "tenant_a", "Ok", "Cat"],
            ),
            # Duplicate tenant_id column
            (
                "INSERT INTO components (id, tenant_id, tenant_id, name, category) VALUES (?, ?, ?, ?, ?)",
                ["c_ok", "tenant_a", "tenant_b", "Ok", "Cat"],
            ),
            # No explicit column list
            (
                "INSERT INTO components VALUES (?, ?, ?, ?)",
                ["c_ok", "tenant_a", "Ok", "Cat"],
            ),
        ]
        for sql, params in bad_calls:
            with self.assertRaises(RuntimeError, msg=f"Should reject: {sql}"):
                asyncio.run(self.tdb_a.execute(sql, params))
        self.assertEqual(self.db.count_rows("components"), before_total)

    def test_insert_or_replace_and_conflict_modifiers_rejected_preserving_other_tenant(self):
        # Colliding primary key 'c_b1' owned by tenant_b must never be overwritten or deleted by tenant_a
        for modifier in ("REPLACE", "ABORT", "FAIL", "ROLLBACK"):
            with self.assertRaises(RuntimeError, msg=f"Should reject INSERT OR {modifier}"):
                asyncio.run(
                    self.tdb_a.execute(
                        f"INSERT OR {modifier} INTO components (id, tenant_id, name, category) VALUES (?, ?, ?, ?)",
                        ["c_b1", "tenant_a", "Overwritten", "Cat"],
                    )
                )
        row_b = self.db.conn.execute("SELECT tenant_id, name FROM components WHERE id = 'c_b1'").fetchone()
        self.assertIsNotNone(row_b)
        self.assertEqual(row_b["tenant_id"], "tenant_b")
        self.assertEqual(row_b["name"], "Sensor B1")

        # Safe INSERT OR IGNORE remains permitted and cannot overwrite tenant_b
        asyncio.run(
            self.tdb_a.execute(
                "INSERT OR IGNORE INTO components (id, tenant_id, name, category) VALUES (?, ?, ?, ?)",
                ["c_b1", "tenant_a", "Ignored", "Cat"],
            )
        )
        row_b_after = self.db.conn.execute("SELECT tenant_id, name FROM components WHERE id = 'c_b1'").fetchone()
        self.assertEqual(row_b_after["tenant_id"], "tenant_b")
        self.assertEqual(row_b_after["name"], "Sensor B1")

    # ------------------------------------------------------------------
    # R5-02: INSERT ... SELECT
    # ------------------------------------------------------------------
    def test_insert_select_bound_tenant_succeeds(self):
        asyncio.run(
            self.tdb_a.execute(
                "INSERT INTO components (id, tenant_id, name, category) "
                "SELECT id || '_copy', ?, name, category FROM components WHERE tenant_id = ?",
                ["tenant_a", "tenant_a"],
            )
        )
        self.assertEqual(self.db.count_rows("components", "tenant_a"), 4)
        self.assertEqual(self.db.count_rows("components", "tenant_b"), 1)

    def test_insert_select_validated_table_column_succeeds(self):
        asyncio.run(
            self.tdb_a.execute(
                "INSERT INTO components (id, tenant_id, name, category) "
                "SELECT c.id || '_dup', c.tenant_id, c.name, c.category "
                "FROM components c WHERE c.tenant_id = ?",
                ["tenant_a"],
            )
        )
        self.assertEqual(self.db.count_rows("components", "tenant_a"), 4)

    def test_insert_select_cross_tenant_projection_and_bypasses_rejected(self):
        before_total = self.db.count_rows("components")
        bad_queries = [
            # R5-02 exact reproduction: SELECT binds tenant_b in projection
            (
                "INSERT INTO components (id, tenant_id, name, category) "
                "SELECT id || '_evil', ?, name, category FROM components WHERE tenant_id = ?",
                ["tenant_b", "tenant_a"],
            ),
            # Literal string in tenant_id projection
            (
                "INSERT INTO components (id, tenant_id, name, category) "
                "SELECT id || '_evil', 'tenant_b', name, category FROM components WHERE tenant_id = ?",
                ["tenant_a"],
            ),
            # Function wrapper in tenant_id projection
            (
                "INSERT INTO components (id, tenant_id, name, category) "
                "SELECT id || '_evil', COALESCE(?, 'tenant_b'), name, category FROM components WHERE tenant_id = ?",
                ["tenant_a", "tenant_a"],
            ),
            # Wildcard projection (ambiguous column alignment)
            (
                "INSERT INTO components (id, tenant_id, name, category) "
                "SELECT * FROM components WHERE tenant_id = ?",
                ["tenant_a"],
            ),
            # Projection count mismatch
            (
                "INSERT INTO components (id, tenant_id, name, category) "
                "SELECT id, tenant_id, name FROM components WHERE tenant_id = ?",
                ["tenant_a"],
            ),
            # LEFT JOIN nullable right-table tenant_id projection
            (
                "INSERT INTO components (id, tenant_id, name, category) "
                "SELECT c.id || '_lj', r.tenant_id, c.name, c.category "
                "FROM components c LEFT JOIN requests r ON c.id = r.component_id AND r.tenant_id = ? "
                "WHERE c.tenant_id = ?",
                ["tenant_a", "tenant_a"],
            ),
            # CTE projection hiding cross-tenant literal
            (
                "INSERT INTO components (id, tenant_id, name, category) "
                "WITH cte AS (SELECT id, 'tenant_b' AS tenant_id, name, category FROM components WHERE tenant_id = ?) "
                "SELECT id || '_cte', cte.tenant_id, name, category FROM cte",
                ["tenant_a"],
            ),
            # UNION second branch injecting tenant_b
            (
                "INSERT INTO components (id, tenant_id, name, category) "
                "SELECT id || '_u1', ?, name, category FROM components WHERE tenant_id = ? "
                "UNION ALL "
                "SELECT id || '_u2', ?, name, category FROM components WHERE tenant_id = ?",
                ["tenant_a", "tenant_a", "tenant_b", "tenant_a"],
            ),
        ]
        for sql, params in bad_queries:
            with self.assertRaises(RuntimeError, msg=f"Should reject: {sql}"):
                asyncio.run(self.tdb_a.execute(sql, params))
        self.assertEqual(self.db.count_rows("components"), before_total)
        self.assertEqual(self.db.count_rows("components", "tenant_b"), 1)

    # ------------------------------------------------------------------
    # Comprehensive SQL Adversarial Suite (JOIN, CTE, Set Ops, Subqueries, Malformed)
    # ------------------------------------------------------------------
    def test_joins_ctes_set_ops_and_subqueries(self):
        # Valid JOIN
        rows = asyncio.run(
            self.tdb_a.query(
                "SELECT c.id FROM components c INNER JOIN requests r ON c.id = r.component_id AND r.tenant_id = ? "
                "WHERE c.tenant_id = ?",
                ["tenant_a", "tenant_a"],
            )
        )
        self.assertEqual([r["id"] for r in rows], ["c_a1"])

        # Valid LEFT JOIN
        rows_lj = asyncio.run(
            self.tdb_a.query(
                "SELECT c.id FROM components c LEFT JOIN requests r ON c.id = r.component_id AND r.tenant_id = ? "
                "WHERE c.tenant_id = ? ORDER BY c.id",
                ["tenant_a", "tenant_a"],
            )
        )
        self.assertEqual([r["id"] for r in rows_lj], ["c_a1", "c_a2"])

        # Valid CTE
        rows_cte = asyncio.run(
            self.tdb_a.query(
                "WITH active_c AS (SELECT id, tenant_id FROM components WHERE tenant_id = ?) "
                "SELECT id FROM active_c ORDER BY id",
                ["tenant_a"],
            )
        )
        self.assertEqual([r["id"] for r in rows_cte], ["c_a1", "c_a2"])

        # Valid UNION / INTERSECT / EXCEPT
        for op in ("UNION", "INTERSECT", "EXCEPT"):
            res = asyncio.run(
                self.tdb_a.query(
                    f"SELECT id FROM components WHERE tenant_id = ? {op} SELECT component_id AS id FROM requests WHERE tenant_id = ?",
                    ["tenant_a", "tenant_a"],
                )
            )
            self.assertIsInstance(res, list)

        # Rejected: unscoped JOIN, unscoped UNION/INTERSECT/EXCEPT, unscoped CTE, correlated subquery
        rejected = [
            ("SELECT c.id FROM components c JOIN requests r ON c.id = r.component_id WHERE c.tenant_id = ?", ["tenant_a"]),
            ("SELECT c.id FROM components c LEFT JOIN requests r ON c.id = r.component_id WHERE c.tenant_id = ?", ["tenant_a"]),
            ("WITH bad AS (SELECT id FROM components) SELECT id FROM bad", []),
            ("SELECT id FROM components WHERE tenant_id = ? UNION SELECT id FROM components", ["tenant_a"]),
            ("SELECT id FROM components WHERE tenant_id = ? INTERSECT SELECT id FROM components", ["tenant_a"]),
            ("SELECT id FROM components WHERE tenant_id = ? EXCEPT SELECT id FROM components", ["tenant_a"]),
            (
                "SELECT id FROM components c WHERE c.tenant_id = ? AND EXISTS (SELECT 1 FROM requests r WHERE r.component_id = c.id)",
                ["tenant_a"],
            ),
            # Placeholder ordering / wrong tenant param
            ("SELECT id FROM components WHERE tenant_id = ?", ["tenant_b"]),
            ("SELECT id FROM components WHERE id = ? AND tenant_id = ?", ["tenant_a", "c_a1"]),
            # Comment / string bypass attempts
            ("SELECT id FROM components /* WHERE tenant_id = ? */", ["tenant_a"]),
            ("SELECT id FROM components WHERE 'tenant_id = ?' != ''", ["tenant_a"]),
            # Malformed / unsupported SQL
            ("SELECT id FROM components WHERE (tenant_id = ?", ["tenant_a"]),
            ("REPLACE INTO components (id, tenant_id, name, category) VALUES (?, ?, ?, ?)", ["c_x", "tenant_a", "X", "C"]),
            ("PRAGMA table_info(components)", []),
            ("SELECT id FROM components WHERE tenant_id = ?; DROP TABLE components", ["tenant_a"]),
            ("UPDATE components SET name = ? FROM requests WHERE components.id = requests.component_id AND components.tenant_id = ?", ["X", "tenant_a"]),
        ]
        for sql, params in rejected:
            with self.assertRaises(RuntimeError, msg=f"Should reject: {sql}"):
                asyncio.run(self.tdb_a.query(sql, params))


if __name__ == "__main__":
    unittest.main()
