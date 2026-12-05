import os
import sqlite3
import tempfile
import unittest

from migrations.migrate import (
    MIGRATION_001,
    MIGRATION_002,
    MIGRATION_003,
    MIGRATION_004,
    apply_001_sqlite,
    apply_004_sqlite,
    backfill_request_tokens_sqlite,
    run_sqlite_migrations,
)


class TestMigrationRunner(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "test_mig.db")

    def tearDown(self):
        self.tmpdir.cleanup()

    def _create_legacy_requests_table(self, with_token_col: bool = False):
        conn = sqlite3.connect(self.db_path)
        if with_token_col:
            conn.execute(
                """
                CREATE TABLE requests (
                    id TEXT PRIMARY KEY,
                    student_id TEXT NOT NULL,
                    status TEXT NOT NULL,
                    verification_token VARCHAR(255)
                )
                """
            )
        else:
            conn.execute(
                """
                CREATE TABLE requests (
                    id TEXT PRIMARY KEY,
                    student_id TEXT NOT NULL,
                    status TEXT NOT NULL
                )
                """
            )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS profiles (
                id TEXT PRIMARY KEY,
                firebase_uid TEXT,
                email TEXT,
                is_active INTEGER DEFAULT 1
            )
            """
        )
        conn.commit()
        conn.close()

    def _create_all_legacy_base_tables(self, conn: sqlite3.Connection, with_token_col: bool = False):
        """Create the complete 11 pre-existing application base tables without migration 001-004 changes."""
        tok_col = ", verification_token VARCHAR(255)" if with_token_col else ""
        conn.executescript(
            f"""
            CREATE TABLE IF NOT EXISTS profiles (id VARCHAR(255) PRIMARY KEY, firebase_uid VARCHAR(255), email VARCHAR(255), is_active INTEGER DEFAULT 1);
            CREATE TABLE IF NOT EXISTS components (id VARCHAR(255) PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS requests (id VARCHAR(255) PRIMARY KEY, student_id VARCHAR(255), status VARCHAR(50){tok_col});
            CREATE TABLE IF NOT EXISTS purchase_orders (id VARCHAR(255) PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS notifications (id VARCHAR(255) PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS reminder_logs (id VARCHAR(255) PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS audit_logs (id VARCHAR(255) PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS otp_verifications (id VARCHAR(255) PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS suppliers (id VARCHAR(255) PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS purchase_invoices (id VARCHAR(255) PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS purchase_invoice_items (id VARCHAR(255) PRIMARY KEY);
            """
        )

    def test_first_and_repeated_migration_run(self):
        self._create_legacy_requests_table(with_token_col=False)

        applied1, backfilled1 = run_sqlite_migrations(self.db_path, backfill=False)
        self.assertEqual(applied1, [MIGRATION_001, MIGRATION_002, MIGRATION_003, MIGRATION_004])
        self.assertEqual(backfilled1, 0)

        # Verify schema_migrations and column + unique index exist
        conn = sqlite3.connect(self.db_path)
        cols = {row[1] for row in conn.execute("PRAGMA table_info(requests)").fetchall()}
        self.assertIn("verification_token", cols)
        self.assertIn("request_code", cols)
        del_cols = {row[1] for row in conn.execute("PRAGMA table_info(account_deletion_jobs)").fetchall()}
        self.assertTrue({"op_id", "profile_id", "firebase_uid", "deletion_mode", "auth_done", "firestore_done", "status", "worker_token", "attempts", "max_attempts", "next_retry_at", "lease_expires_at", "last_error_category"}.issubset(del_cols))
        mig_rows = conn.execute("SELECT version FROM schema_migrations ORDER BY version").fetchall()
        self.assertEqual(mig_rows, [(MIGRATION_001,), (MIGRATION_002,), (MIGRATION_003,), (MIGRATION_004,)])
        idx_rows = conn.execute("PRAGMA index_list(requests)").fetchall()
        self.assertTrue(any(r[1] == "idx_requests_verification_token_unique" and r[2] == 1 for r in idx_rows))
        conn.close()

        # Repeated run must be idempotent
        applied2, backfilled2 = run_sqlite_migrations(self.db_path, backfill=False)
        self.assertEqual(applied2, [])
        self.assertEqual(backfilled2, 0)

    def test_existing_column_handling_and_unique_index(self):
        self._create_legacy_requests_table(with_token_col=True)
        conn = sqlite3.connect(self.db_path)
        conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('r1', 's1', 'pending', NULL)")
        conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('r2', 's2', 'pending', NULL)")
        conn.commit()
        conn.close()

        applied, backfilled = run_sqlite_migrations(self.db_path, backfill=False)
        self.assertEqual(applied, [MIGRATION_001, MIGRATION_002, MIGRATION_003, MIGRATION_004])
        self.assertEqual(backfilled, 2)

        # Unique index must allow multiple NULLs (inserted post-migration) but reject duplicate non-null tokens
        conn = sqlite3.connect(self.db_path)
        conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('r_n1', 's1', 'pending', NULL)")
        conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('r_n2', 's2', 'pending', NULL)")
        conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('r3', 's3', 'pending', 'tok-1')")
        with self.assertRaises(sqlite3.IntegrityError):
            conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('r4', 's4', 'pending', 'tok-1')")
        conn.close()

    def test_rollback_on_failure_with_duplicate_tokens(self):
        self._create_legacy_requests_table(with_token_col=True)
        conn = sqlite3.connect(self.db_path)
        conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('r1', 's1', 'pending', 'dup-tok')")
        conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('r2', 's2', 'pending', 'dup-tok')")
        conn.commit()
        conn.close()

        with self.assertRaises(sqlite3.IntegrityError):
            run_sqlite_migrations(self.db_path, backfill=False)

        # Ensure schema_migrations was rolled back or has no 001 record
        conn = sqlite3.connect(self.db_path)
        try:
            has_table = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'"
            ).fetchone()
            if has_table:
                self.assertEqual(conn.execute("SELECT version FROM schema_migrations").fetchall(), [])
        finally:
            conn.close()

    def test_legacy_backfill_and_repeated_backfill(self):
        self._create_legacy_requests_table(with_token_col=True)
        conn = sqlite3.connect(self.db_path)
        conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('r1', 's1', 'approved', NULL)")
        conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('r2', 's2', 'issued', '')")
        conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('r3', 's3', 'returned', 'keep-existing')")
        conn.commit()
        conn.close()

        applied1, backfilled1 = run_sqlite_migrations(self.db_path, backfill=True)
        self.assertEqual(applied1, [MIGRATION_001, MIGRATION_002, MIGRATION_003, MIGRATION_004])
        self.assertEqual(backfilled1, 2)

        conn = sqlite3.connect(self.db_path)
        rows = dict(conn.execute("SELECT id, verification_token FROM requests").fetchall())
        self.assertTrue(rows["r1"] and len(rows["r1"]) >= 16)
        self.assertTrue(rows["r2"] and len(rows["r2"]) >= 16)
        self.assertNotEqual(rows["r1"], rows["r2"])
        self.assertEqual(rows["r3"], "keep-existing")
        # Existing status fields must remain untouched
        statuses = dict(conn.execute("SELECT id, status FROM requests").fetchall())
        self.assertEqual(statuses, {"r1": "approved", "r2": "issued", "r3": "returned"})
        conn.close()

        # Repeated backfill must be a no-op
        applied2, backfilled2 = run_sqlite_migrations(self.db_path, backfill=True)
        self.assertEqual(applied2, [])
        self.assertEqual(backfilled2, 0)

    def test_empty_database_missing_requests_table_rolls_back(self):
        with self.assertRaises(sqlite3.OperationalError):
            run_sqlite_migrations(self.db_path, backfill=False)

        conn = sqlite3.connect(self.db_path)
        try:
            has_table = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'"
            ).fetchone()
            if has_table:
                self.assertEqual(conn.execute("SELECT version FROM schema_migrations").fetchall(), [])
        finally:
            conn.close()

    def test_rejects_cloudflare_d1_or_http_urls(self):
        for bad_target in ("https://api.cloudflare.com/client/v4/d1", "http://localhost:8787", "d1://prod"):
            with self.assertRaises(ValueError):
                run_sqlite_migrations(bad_target, backfill=False)

    def test_begin_immediate_acquired_before_status_check(self):
        """Task 3: Verify apply_001_sqlite acquires BEGIN IMMEDIATE before checking schema_migrations."""
        self._create_legacy_requests_table(with_token_col=False)
        conn = sqlite3.connect(self.db_path)
        executed = []

        class TracingConn:
            def __init__(self, inner):
                self._inner = inner
            def execute(self, sql, *args, **kwargs):
                executed.append(sql.strip().split("\n")[0])
                return self._inner.execute(sql, *args, **kwargs)
            def commit(self):
                return self._inner.commit()
            def rollback(self):
                return self._inner.rollback()

        try:
            self.assertTrue(apply_001_sqlite(TracingConn(conn)))
            self.assertEqual(executed[0], "BEGIN IMMEDIATE")
            executed.clear()
            self.assertFalse(apply_001_sqlite(TracingConn(conn)))
            self.assertEqual(executed[0], "BEGIN IMMEDIATE")
        finally:
            conn.close()

    def test_round7_multiple_empty_and_null_tokens_allowed_before_backfill(self):
        """Round 7: Partial unique index must allow multiple NULL and multiple '' tokens while enforcing uniqueness for non-empty tokens."""
        self._create_legacy_requests_table(with_token_col=True)
        conn = sqlite3.connect(self.db_path)
        conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('n1', 's1', 'pending', NULL)")
        conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('n2', 's2', 'pending', NULL)")
        conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('e1', 's3', 'pending', '')")
        conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('e2', 's4', 'pending', '')")
        conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('v1', 's5', 'approved', 'valid-unique-1')")
        conn.commit()
        conn.close()

        # Migration 001 + 002 + 003 + 004 must succeed with multiple NULLs and multiple ''s
        applied, backfilled = run_sqlite_migrations(self.db_path, backfill=True)
        self.assertEqual(applied, [MIGRATION_001, MIGRATION_002, MIGRATION_003, MIGRATION_004])
        self.assertEqual(backfilled, 4)

        conn = sqlite3.connect(self.db_path)
        try:
            rows = dict(conn.execute("SELECT id, verification_token FROM requests").fetchall())
            # Existing valid token unchanged
            self.assertEqual(rows["v1"], "valid-unique-1")
            # All 4 NULL/empty tokens received unique non-empty tokens
            generated = [rows["n1"], rows["n2"], rows["e1"], rows["e2"]]
            self.assertTrue(all(t and len(t) >= 16 for t in generated))
            self.assertEqual(len(set(generated)), 4)

            # Unique index must reject duplicate non-empty tokens after migration
            with self.assertRaises(sqlite3.IntegrityError):
                conn.execute(
                    "INSERT INTO requests (id, student_id, status, verification_token) VALUES ('dup', 's6', 'pending', 'valid-unique-1')"
                )
        finally:
            conn.close()

        # Re-running migration + backfill does not corrupt data or create duplicate migration records
        applied2, backfilled2 = run_sqlite_migrations(self.db_path, backfill=True)
        self.assertEqual(applied2, [])
        self.assertEqual(backfilled2, 0)
        conn = sqlite3.connect(self.db_path)
        try:
            rows_after = dict(conn.execute("SELECT id, verification_token FROM requests").fetchall())
            self.assertEqual(rows_after, rows)
            mig_count = conn.execute("SELECT COUNT(*) FROM schema_migrations WHERE version = ?", (MIGRATION_001,)).fetchone()[0]
            self.assertEqual(mig_count, 1)
        finally:
            conn.close()

    def test_round7_real_d1_sql_files_execution_and_backfill(self):
        """Round 7: Execute actual 001 and 002 D1 SQL files against real SQLite to verify syntax, partial index, and backfill."""
        self._create_legacy_requests_table(with_token_col=False)
        conn = sqlite3.connect(self.db_path)
        conn.execute("INSERT INTO requests (id, student_id, status) VALUES ('d1-r1', 's1', 'pending')")
        conn.execute("INSERT INTO requests (id, student_id, status) VALUES ('d1-r2', 's2', 'approved')")
        conn.commit()
        conn.close()

        mig_dir = os.path.join(os.path.dirname(__file__), "migrations")
        with open(os.path.join(mig_dir, "001_add_request_verification_token.sql"), "r", encoding="utf-8") as f:
            sql_001 = f.read()
        with open(os.path.join(mig_dir, "002_backfill_request_verification_tokens_d1.sql"), "r", encoding="utf-8") as f:
            sql_002 = f.read()

        conn = sqlite3.connect(self.db_path)
        try:
            conn.executescript(sql_001)
            # Simulate empty-string legacy rows inserted before backfill
            conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('d1-e1', 's3', 'pending', '')")
            conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('d1-e2', 's4', 'pending', '')")
            conn.execute("INSERT INTO requests (id, student_id, status, verification_token) VALUES ('d1-v1', 's5', 'issued', 'existing-d1-tok')")
            conn.commit()

            conn.executescript(sql_002)

            rows = dict(conn.execute("SELECT id, verification_token FROM requests").fetchall())
            self.assertEqual(rows["d1-v1"], "existing-d1-tok")
            missing = conn.execute("SELECT COUNT(*) FROM requests WHERE verification_token IS NULL OR verification_token = ''").fetchone()[0]
            self.assertEqual(missing, 0)
            all_tokens = list(rows.values())
            self.assertEqual(len(set(all_tokens)), 5)

            # Re-running 002 backfill must preserve all tokens
            conn.executescript(sql_002)
            rows_repeat = dict(conn.execute("SELECT id, verification_token FROM requests").fetchall())
            self.assertEqual(rows_repeat, rows)
        finally:
            conn.close()

    def test_phase2_firestore_readonly_audit_checks_and_redaction(self):
        """Phase 2: Verify all 8 read-only Firestore/D1 audit checks, error/warning/info categorization, and PII/UID redaction."""
        import json
        from unittest.mock import MagicMock
        from migrations.audit_firestore_profiles_readonly import audit_profiles_readonly

        conn = sqlite3.connect(self.db_path)
        try:
            conn.execute(
                """
                CREATE TABLE profiles (
                    id TEXT PRIMARY KEY,
                    firebase_uid TEXT,
                    email TEXT,
                    full_name TEXT,
                    phone TEXT,
                    role TEXT,
                    is_active INTEGER
                )
                """
            )
            # 1. Clean canonical match
            conn.execute("INSERT INTO profiles VALUES ('d1-ok', 'fb-uid-ok-1234', 'ok@kgkite.ac.in', 'Ok User', '9999999991', 'student', 1)")
            # 2. Active D1 profile with NULL/empty firebase_uid
            conn.execute("INSERT INTO profiles VALUES ('d1-nouid', '', 'nouid@kgkite.ac.in', 'NoUid User', '9999999992', 'student', 1)")
            # 3 & 4. Duplicate firebase_uid in D1
            conn.execute("INSERT INTO profiles VALUES ('d1-dup1', 'fb-uid-dup-5678', 'dup1@kgkite.ac.in', 'Dup One', '9999999993', 'student', 1)")
            conn.execute("INSERT INTO profiles VALUES ('d1-dup2', 'fb-uid-dup-5678', 'dup2@kgkite.ac.in', 'Dup Two', '9999999994', 'student', 1)")
            # 5. Missing canonical Firestore doc for active D1 user
            conn.execute("INSERT INTO profiles VALUES ('d1-miss', 'fb-uid-miss-9012', 'miss@kgkite.ac.in', 'Missing User', '9999999995', 'faculty', 1)")
            # 6. Role mismatch
            conn.execute("INSERT INTO profiles VALUES ('d1-role', 'fb-uid-role-3456', 'role@kgkite.ac.in', 'Role User', '9999999996', 'student', 1)")
            # 7. Inactive D1 user with active Firestore access (both active_status_mismatch and inactive_d1_active_firestore_access)
            conn.execute("INSERT INTO profiles VALUES ('d1-inact', 'fb-uid-inact-7890', 'inact@kgkite.ac.in', 'Inactive User', '9999999997', 'student', 0)")
            # 8. Inactive D1 user missing Firestore doc (warning only)
            conn.execute("INSERT INTO profiles VALUES ('d1-inact-miss', 'fb-uid-inact-miss', 'inactm@kgkite.ac.in', 'Inactive Miss', '9999999998', 'student', 0)")
            conn.commit()
        finally:
            conn.close()

        def make_doc(doc_id, data):
            d = MagicMock()
            d.id = doc_id
            d.to_dict.return_value = data
            return d

        fs_docs = [
            make_doc("fb-uid-ok-1234", {"firebase_uid": "fb-uid-ok-1234", "role": "student", "is_active": True}),
            make_doc("fb-uid-dup-5678", {"firebase_uid": "fb-uid-dup-5678", "role": "student", "is_active": True}),
            # Non-UID-keyed doc AND duplicate Firestore UID mapping for fb-uid-dup-5678
            make_doc("legacy-doc-dup", {"firebase_uid": "fb-uid-dup-5678", "role": "student", "is_active": True}),
            make_doc("fb-uid-role-3456", {"firebase_uid": "fb-uid-role-3456", "role": "admin", "is_active": True}),
            make_doc("fb-uid-inact-7890", {"firebase_uid": "fb-uid-inact-7890", "role": "student", "is_active": True}),
        ]
        mock_fs = MagicMock()
        mock_col = mock_fs.collection.return_value
        mock_col.stream.return_value = fs_docs

        report = audit_profiles_readonly(self.db_path, fs_client=mock_fs)

        # Read-only guarantee: no write methods called on Firestore
        mock_col.document.assert_not_called()
        mock_col.add.assert_not_called()

        errors = report["errors"]
        warnings = report["warnings"]
        info = report["informational"]

        self.assertEqual(len(errors["active_d1_missing_firebase_uid"]), 1)
        self.assertEqual(len(errors["duplicate_d1_firebase_uids"]), 1)
        self.assertEqual(len(errors["duplicate_firestore_uid_mappings"]), 1)
        self.assertEqual(len(errors["missing_canonical_firestore_docs"]), 1)
        self.assertEqual(len(errors["role_mismatches"]), 1)
        self.assertEqual(len(errors["active_status_mismatches"]), 1)
        self.assertEqual(len(errors["inactive_d1_active_firestore_access"]), 1)
        self.assertEqual(len(warnings["missing_inactive_firestore_docs"]), 1)
        self.assertEqual(len(warnings["non_uid_keyed_firestore_docs"]), 1)

        self.assertEqual(report["summary"]["error_count"], 7)
        self.assertEqual(report["summary"]["warning_count"], 2)
        self.assertEqual(info["total_d1_profiles"], 8)
        self.assertEqual(info["total_firestore_profiles"], 5)

        # Verify no PII or raw UIDs appear in serialized output
        serialized = json.dumps(report)
        for sensitive in (
            "kgkite.ac.in", "Ok User", "9999999991",
            "fb-uid-ok-1234", "fb-uid-dup-5678", "fb-uid-miss-9012",
            "fb-uid-role-3456", "fb-uid-inact-7890", "legacy-doc-dup",
        ):
            self.assertNotIn(sensitive, serialized)

    def test_phase2_2_firestore_audit_requires_valid_d1_snapshot(self):
        """Phase 2.2: Firestore audit requires a valid D1/SQLite snapshot and rejects missing/invalid snapshots before touching Firestore."""
        import subprocess
        import sys
        from unittest.mock import MagicMock, patch
        from migrations.audit_firestore_profiles_readonly import audit_profiles_readonly

        script_path = os.path.join(os.path.dirname(__file__), "migrations", "audit_firestore_profiles_readonly.py")

        # 1. Missing --sqlite-path CLI argument
        proc = subprocess.run([sys.executable, script_path], capture_output=True, text=True)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("--sqlite-path", proc.stderr)

        # 2. Empty path (never connects to Firestore)
        with patch("migrations.audit_firestore_profiles_readonly._init_firestore_client") as mock_init:
            for bad_path in ("", "   "):
                with self.assertRaises(ValueError):
                    audit_profiles_readonly(bad_path)
            mock_init.assert_not_called()

        # 3. Nonexistent file (never connects to Firestore)
        with patch("migrations.audit_firestore_profiles_readonly._init_firestore_client") as mock_init:
            with self.assertRaises(FileNotFoundError):
                audit_profiles_readonly(self.db_path + ".does-not-exist")
            mock_init.assert_not_called()

        # 4. Missing profiles table (never connects to Firestore)
        conn = sqlite3.connect(self.db_path)
        conn.execute("CREATE TABLE other_table (id TEXT PRIMARY KEY)")
        conn.commit()
        conn.close()
        with patch("migrations.audit_firestore_profiles_readonly._init_firestore_client") as mock_init:
            with self.assertRaises(ValueError) as ctx:
                audit_profiles_readonly(self.db_path)
            self.assertIn("profiles", str(ctx.exception))
            mock_init.assert_not_called()

        # 5. Missing required columns (never connects to Firestore)
        no_cols_db = self.db_path + ".nocols.db"
        conn2 = sqlite3.connect(no_cols_db)
        conn2.execute("CREATE TABLE profiles (id TEXT PRIMARY KEY, email TEXT)")
        conn2.commit()
        conn2.close()
        try:
            with patch("migrations.audit_firestore_profiles_readonly._init_firestore_client") as mock_init:
                with self.assertRaises(ValueError) as ctx2:
                    audit_profiles_readonly(no_cols_db)
                self.assertIn("missing required columns", str(ctx2.exception))
                mock_init.assert_not_called()
        finally:
            if os.path.exists(no_cols_db):
                os.remove(no_cols_db)

        # 6. Valid read-only snapshot succeeds
        valid_db = self.db_path + ".valid.db"
        conn3 = sqlite3.connect(valid_db)
        conn3.execute("CREATE TABLE profiles (id TEXT PRIMARY KEY, firebase_uid TEXT, role TEXT, is_active INTEGER)")
        conn3.execute("INSERT INTO profiles VALUES ('v-1', 'fb-v-1', 'student', 1)")
        conn3.commit()
        conn3.close()
        try:
            doc = MagicMock()
            doc.id = "fb-v-1"
            doc.to_dict.return_value = {"firebase_uid": "fb-v-1", "role": "student", "is_active": True}
            mock_fs = MagicMock()
            mock_fs.collection.return_value.stream.return_value = [doc]
            res = audit_profiles_readonly(valid_db, fs_client=mock_fs)
            self.assertEqual(res["summary"]["error_count"], 0)
            self.assertEqual(res["informational"]["matched_canonical_profiles"], 1)
        finally:
            if os.path.exists(valid_db):
                os.remove(valid_db)

    def test_phase4_35_sql_migration_004_idempotent_and_indexed(self):
        sql_path = os.path.join(
            os.path.dirname(__file__),
            "migrations",
            "004_add_account_deletion_recovery.sql",
        )
        with open(sql_path, "r", encoding="utf-8") as f:
            sql_004 = f.read()

        conn = sqlite3.connect(self.db_path)
        try:
            conn.execute(
                "CREATE TABLE schema_migrations (version VARCHAR(255) PRIMARY KEY, applied_at VARCHAR(255) NOT NULL)"
            )
            conn.executescript(sql_004)
            # Idempotent re-execution
            conn.executescript(sql_004)
            cols = {row[1] for row in conn.execute("PRAGMA table_info(account_deletion_jobs)").fetchall()}
            self.assertTrue({"op_id", "profile_id", "firebase_uid", "status", "worker_token", "attempts", "max_attempts", "next_retry_at", "lease_expires_at"}.issubset(cols))
            idxs = {row[1] for row in conn.execute("PRAGMA index_list(account_deletion_jobs)").fetchall()}
            self.assertIn("idx_account_deletion_jobs_status_next_retry", idxs)
            self.assertIn("idx_account_deletion_jobs_profile_id", idxs)
            versions = [r[0] for r in conn.execute("SELECT version FROM schema_migrations").fetchall()]
            self.assertEqual(versions, [MIGRATION_004])
        finally:
            conn.close()

    def test_phase4_36_migration_004_constraints_and_existing_db(self):
        from migrations.migrate import apply_001_sqlite, apply_002_sqlite, apply_003_sqlite, apply_004_sqlite

        # Existing DB with 001 + 002 + 003 already applied
        self._create_legacy_requests_table(with_token_col=False)
        conn = sqlite3.connect(self.db_path)
        try:
            self.assertTrue(apply_001_sqlite(conn))
            applied_002, _ = apply_002_sqlite(conn)
            self.assertTrue(applied_002)
            self.assertTrue(apply_003_sqlite(conn))
            self.assertTrue(apply_004_sqlite(conn))
            # Duplicate migration attempt is a safe no-op
            self.assertFalse(apply_004_sqlite(conn))

            # CHECK constraint rejects invalid status and invalid deletion_mode
            with self.assertRaises(sqlite3.IntegrityError):
                conn.execute(
                    "INSERT INTO account_deletion_jobs (op_id, profile_id, status, created_at, updated_at) VALUES ('bad-st', 'p1', 'invalid_status', 't', 't')"
                )
            with self.assertRaises(sqlite3.IntegrityError):
                conn.execute(
                    "INSERT INTO account_deletion_jobs (op_id, profile_id, deletion_mode, created_at, updated_at) VALUES ('bad-dm', 'p1', 'purge', 't', 't')"
                )

            # Partial unique index allows completed + new active job for same profile_id, but rejects two active jobs
            conn.execute(
                "INSERT INTO account_deletion_jobs (op_id, profile_id, status, created_at, updated_at) VALUES ('op-done', 'p-dup', 'completed', 't1', 't1')"
            )
            conn.execute(
                "INSERT INTO account_deletion_jobs (op_id, profile_id, status, created_at, updated_at) VALUES ('op-act1', 'p-dup', 'pending', 't2', 't2')"
            )
            with self.assertRaises(sqlite3.IntegrityError):
                conn.execute(
                    "INSERT INTO account_deletion_jobs (op_id, profile_id, status, created_at, updated_at) VALUES ('op-act2', 'p-dup', 'in_progress', 't3', 't3')"
                )
        finally:
            conn.close()

    def test_phase4_39_004_creates_schema_migrations_when_missing(self):
        """004_add_account_deletion_recovery.sql must succeed even when schema_migrations does not yet exist."""
        sql_path = os.path.join(
            os.path.dirname(__file__),
            "migrations",
            "004_add_account_deletion_recovery.sql",
        )
        with open(sql_path, "r", encoding="utf-8") as f:
            sql_004 = f.read()

        conn = sqlite3.connect(self.db_path)
        try:
            # No schema_migrations table exists yet
            conn.executescript(sql_004)
            versions = [r[0] for r in conn.execute("SELECT version FROM schema_migrations").fetchall()]
            self.assertEqual(versions, [MIGRATION_004])
            tbls = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            self.assertIn("account_deletion_jobs", tbls)
        finally:
            conn.close()

    def test_phase4_39_d1_preflight_partial_and_ledger_checks(self):
        """D1-compatible preflight/migrator handles missing ledger, partial migrations, duplicates, identity mismatch, and reruns."""
        import asyncio
        from migrations.migrate import MIGRATION_002, preflight_d1_migrations, apply_d1_migrations
        from app.main import Statement, ResultSet

        class FakeD1Client:
            def __init__(self, db_path: str, database_id: str = "ecf93e46-708d-44ca-885f-ffc169f0fce5"):
                self.database_id = database_id
                self.conn = sqlite3.connect(db_path)
                self.conn.row_factory = sqlite3.Row

            async def execute(self, sql: str, args=None):
                return (await self.batch([Statement(sql, args or [])]))[0]

            async def batch(self, stmts):
                cur = self.conn.cursor()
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
                    self.conn.commit()
                    return out
                except Exception:
                    self.conn.rollback()
                    raise
                finally:
                    cur.close()

        async def run_d1_checks():
            # 1. Database identity mismatch fails closed
            db1 = FakeD1Client(self.db_path, database_id="wrong-db-id")
            try:
                with self.assertRaises(RuntimeError):
                    await preflight_d1_migrations(db1, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5")
            finally:
                db1.conn.close()

            # 2. Missing ledger on existing base tables -> preflight sees ledger_exists=False, apply_d1_migrations applies 001, 003, 004, rerun is no-op
            db2_path = self.db_path + ".d1ok.db"
            c2 = sqlite3.connect(db2_path)
            self._create_all_legacy_base_tables(c2, with_token_col=False)
            c2.commit()
            c2.close()
            db2 = FakeD1Client(db2_path)
            try:
                dry = await apply_d1_migrations(db2, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5", dry_run=True)
                self.assertFalse(dry["ledger_exists"])
                self.assertTrue(dry["safe_to_apply"])
                self.assertEqual(dry["applied_now"], [])

                res = await apply_d1_migrations(db2, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5", dry_run=False)
                self.assertEqual(res["applied_now"], [MIGRATION_001, MIGRATION_002, MIGRATION_003, MIGRATION_004])
                self.assertTrue(res["ledger_exists"])

                rerun = await apply_d1_migrations(db2, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5", dry_run=False)
                self.assertEqual(rerun["applied_now"], [])
                self.assertEqual(rerun["pending_migrations"], [])
            finally:
                db2.conn.close()
                if os.path.exists(db2_path):
                    os.remove(db2_path)

            # 3. Partial migration: column exists without ledger -> preflight refuses with inconsistency
            db3_path = self.db_path + ".d1partial.db"
            c3 = sqlite3.connect(db3_path)
            c3.execute("CREATE TABLE requests (id TEXT PRIMARY KEY, verification_token TEXT)")
            c3.execute("CREATE TABLE profiles (id TEXT PRIMARY KEY)")
            c3.commit()
            c3.close()
            db3 = FakeD1Client(db3_path)
            try:
                pre3 = await preflight_d1_migrations(db3, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5")
                self.assertFalse(pre3["safe_to_apply"])
                self.assertTrue(any("001" in msg for msg in pre3["inconsistencies"]))
                with self.assertRaises(RuntimeError):
                    await apply_d1_migrations(db3, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5", dry_run=False)
            finally:
                db3.conn.close()
                if os.path.exists(db3_path):
                    os.remove(db3_path)

        asyncio.run(run_d1_checks())

    def test_phase4_40_migration_002_backfill_empty_and_chunked_d1(self):
        """Phase 4.40: Migration 002 runs in order 001->002->003->004, preserves valid tokens, handles >50 rows, and blocks partial backfill."""
        import asyncio
        from app.main import Statement, ResultSet
        from migrations.migrate import (
            MIGRATION_001,
            MIGRATION_002,
            MIGRATION_003,
            MIGRATION_004,
            apply_d1_migrations,
            preflight_d1_migrations,
        )

        class FakeD1Client:
            def __init__(self, path):
                self.database_id = "ecf93e46-708d-44ca-885f-ffc169f0fce5"
                self.conn = sqlite3.connect(path)
                self.conn.row_factory = sqlite3.Row

            async def execute(self, sql, args=None):
                return (await self.batch([Statement(sql, args or [])]))[0]

            async def batch(self, stmts):
                cur = self.conn.cursor()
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
                    self.conn.commit()
                    return out
                except Exception:
                    self.conn.rollback()
                    raise
                finally:
                    cur.close()

        async def run_002_checks():
            # 1. Legacy DB with 65 missing tokens + 1 valid token (tests >50 chunked batching & token preservation)
            db_path = self.db_path + ".d1_002.db"
            c = sqlite3.connect(db_path)
            self._create_all_legacy_base_tables(c, with_token_col=False)
            c.execute("INSERT INTO requests (id, student_id, status) VALUES ('keep-1', 's0', 'approved')")
            for idx in range(65):
                c.execute("INSERT INTO requests (id, student_id, status) VALUES (?, ?, 'pending')", (f"legacy-{idx}", f"stu-{idx}"))
            c.commit()
            c.close()

            db = FakeD1Client(db_path)
            try:
                res1 = await apply_d1_migrations(db, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5", dry_run=False)
                self.assertEqual(res1["applied_now"], [MIGRATION_001, MIGRATION_002, MIGRATION_003, MIGRATION_004])
                self.assertEqual(res1["missing_tokens_count"], 0)

                # Set keep-1 to empty and simulate interrupted/corrupt 002 state -> preflight must block
                db.conn.execute("UPDATE requests SET verification_token = '' WHERE id = 'keep-1'")
                db.conn.commit()
                pre_bad = await preflight_d1_migrations(db, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5")
                self.assertFalse(pre_bad["safe_to_apply"])
                self.assertTrue(any("002" in msg for msg in pre_bad["inconsistencies"]))
            finally:
                db.conn.close()
                if os.path.exists(db_path):
                    os.remove(db_path)

            # 2. Existing valid token preserved while NULL/empty tokens backfilled
            db2_path = self.db_path + ".d1_002_preserve.db"
            c2 = sqlite3.connect(db2_path)
            self._create_all_legacy_base_tables(c2, with_token_col=True)
            c2.execute("CREATE UNIQUE INDEX idx_requests_verification_token_unique ON requests(verification_token) WHERE verification_token IS NOT NULL AND verification_token != ''")
            c2.execute("CREATE TABLE schema_migrations (version VARCHAR(255) PRIMARY KEY, applied_at VARCHAR(255) NOT NULL)")
            c2.execute("INSERT INTO schema_migrations VALUES (?, '2026-01-01T00:00:00Z')", (MIGRATION_001,))
            c2.execute("INSERT INTO requests VALUES ('r-valid', 's1', 'approved', 'existing-token-123')")
            c2.execute("INSERT INTO requests VALUES ('r-null', 's2', 'pending', NULL)")
            c2.execute("INSERT INTO requests VALUES ('r-empty', 's3', 'pending', '')")
            c2.commit()
            c2.close()

            db2 = FakeD1Client(db2_path)
            try:
                res2 = await apply_d1_migrations(db2, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5", dry_run=False)
                self.assertEqual(res2["applied_now"], [MIGRATION_002, MIGRATION_003, MIGRATION_004])
                rows = dict(db2.conn.execute("SELECT id, verification_token FROM requests").fetchall())
                self.assertEqual(rows["r-valid"], "existing-token-123")
                self.assertTrue(rows["r-null"] and len(rows["r-null"]) >= 16)
                self.assertTrue(rows["r-empty"] and len(rows["r-empty"]) >= 16)
                self.assertNotEqual(rows["r-null"], rows["r-empty"])
            finally:
                db2.conn.close()
                if os.path.exists(db2_path):
                    os.remove(db2_path)

        asyncio.run(run_002_checks())

    def test_phase4_40_remote_identity_and_ledger_index_anomalies(self):
        """Phase 4.40: Remote D1 requires explicit expected_database_id and rejects bad index definitions or ledger anomalies."""
        import asyncio
        from app.main import Statement, ResultSet
        from migrations.migrate import (
            MIGRATION_001,
            MIGRATION_002,
            MIGRATION_003,
            preflight_d1_migrations,
            verify_target_database_identity,
        )

        class FakeRemoteD1:
            def __init__(self, path, database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5"):
                self.database_id = database_id
                self.conn = sqlite3.connect(path)
                self.conn.row_factory = sqlite3.Row

            async def execute(self, sql, args=None):
                return (await self.batch([Statement(sql, args or [])]))[0]

            async def batch(self, stmts):
                cur = self.conn.cursor()
                out = []
                for s in stmts:
                    cur.execute(s.sql, s.args or [])
                    if cur.description is not None:
                        rows = cur.fetchall()
                        cols = list(rows[0].keys()) if rows else []
                        out.append(ResultSet(cols, [list(r) for r in rows], 0))
                    else:
                        out.append(ResultSet([], [], cur.rowcount))
                self.conn.commit()
                cur.close()
                return out

        async def run_anomaly_checks():
            db_path = self.db_path + ".d1_anom.db"
            c = sqlite3.connect(db_path)
            c.execute("CREATE TABLE requests (id TEXT PRIMARY KEY, verification_token TEXT)")
            # Non-unique, non-partial index with the expected name -> must be rejected!
            c.execute("CREATE INDEX idx_requests_verification_token_unique ON requests(verification_token)")
            c.execute("CREATE TABLE profiles (id TEXT PRIMARY KEY)")
            c.execute("CREATE TABLE schema_migrations (version VARCHAR(255), applied_at VARCHAR(255))")
            c.execute("INSERT INTO schema_migrations VALUES (?, '2026-01-01')", (MIGRATION_001,))
            c.execute("INSERT INTO schema_migrations VALUES (?, '2026-01-01')", (MIGRATION_001,))
            c.execute("INSERT INTO schema_migrations VALUES ('999_unknown', '2026-01-01')")
            c.commit()
            c.close()

            db = FakeRemoteD1(db_path)
            try:
                # Remote D1 without expected_database_id must fail
                with self.assertRaises(RuntimeError):
                    await verify_target_database_identity(db, None)
                with self.assertRaises(RuntimeError):
                    await verify_target_database_identity(db, "")
                # Remote D1 with 'local-sqlite' mismatch must fail
                with self.assertRaises(RuntimeError):
                    await verify_target_database_identity(db, "local-sqlite")

                pre = await preflight_d1_migrations(db, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5")
                self.assertFalse(pre["safe_to_apply"])
                joined = " | ".join(pre["inconsistencies"])
                self.assertIn("Duplicate migration versions", joined)
                self.assertIn("Unknown migration versions", joined)
                self.assertIn("partial unique index definition", joined)
            finally:
                db.conn.close()
                if os.path.exists(db_path):
                    os.remove(db_path)

            # Out-of-order ledger: 003 recorded without 002
            db2_path = self.db_path + ".d1_ooo.db"
            c2 = sqlite3.connect(db2_path)
            c2.execute("CREATE TABLE requests (id TEXT PRIMARY KEY, verification_token TEXT, request_code TEXT)")
            c2.execute("CREATE UNIQUE INDEX idx_requests_verification_token_unique ON requests(verification_token) WHERE verification_token IS NOT NULL AND verification_token != ''")
            c2.execute("CREATE UNIQUE INDEX idx_requests_request_code_unique ON requests(request_code) WHERE request_code IS NOT NULL AND request_code != ''")
            c2.execute("CREATE TABLE profiles (id TEXT PRIMARY KEY, auth_sync_status TEXT)")
            c2.execute("CREATE TABLE schema_migrations (version VARCHAR(255) PRIMARY KEY, applied_at VARCHAR(255) NOT NULL)")
            c2.execute("INSERT INTO schema_migrations VALUES (?, '2026-01-01')", (MIGRATION_001,))
            c2.execute("INSERT INTO schema_migrations VALUES (?, '2026-01-01')", (MIGRATION_003,))
            c2.commit()
            c2.close()
            db2 = FakeRemoteD1(db2_path)
            try:
                pre2 = await preflight_d1_migrations(db2, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5")
                self.assertFalse(pre2["safe_to_apply"])
                self.assertTrue(any("prerequisite migrations" in msg for msg in pre2["inconsistencies"]))
            finally:
                db2.conn.close()
                if os.path.exists(db2_path):
                    os.remove(db2_path)

        asyncio.run(run_anomaly_checks())

    def test_phase4_41_sqlite_strict_order_and_prereq_guards(self):
        """Phase 4.41: SQLite enforces 001->002->003->004 even when backfill=False, and 003/004 fail if prerequisites are missing."""
        from migrations.migrate import (
            apply_001_sqlite,
            apply_002_sqlite,
            apply_003_sqlite,
            apply_004_sqlite,
        )

        # 1. Fresh legacy DB executes 001, 002, 003, 004 in order even with backfill=False
        self._create_legacy_requests_table(with_token_col=False)
        conn = sqlite3.connect(self.db_path)
        conn.execute("INSERT INTO requests (id, student_id, status) VALUES ('leg-1', 's1', 'pending')")
        conn.commit()
        conn.close()

        applied, backfilled = run_sqlite_migrations(self.db_path, backfill=False)
        self.assertEqual(applied, [MIGRATION_001, MIGRATION_002, MIGRATION_003, MIGRATION_004])
        self.assertEqual(backfilled, 1)

        # Second run applies nothing
        applied2, backfilled2 = run_sqlite_migrations(self.db_path, backfill=False)
        self.assertEqual(applied2, [])
        self.assertEqual(backfilled2, 0)

        # 2. Direct invocation of 003 before 002 fails; direct invocation of 004 before 003 fails
        p2 = self.db_path + ".prereq.db"
        c2 = sqlite3.connect(p2)
        c2.execute("CREATE TABLE requests (id TEXT PRIMARY KEY, student_id TEXT, status TEXT)")
        c2.execute("CREATE TABLE profiles (id TEXT PRIMARY KEY, firebase_uid TEXT, email TEXT)")
        c2.commit()
        try:
            self.assertTrue(apply_001_sqlite(c2))
            with self.assertRaises(RuntimeError):
                apply_003_sqlite(c2)
            applied_002, _ = apply_002_sqlite(c2)
            self.assertTrue(applied_002)
            with self.assertRaises(RuntimeError):
                apply_004_sqlite(c2)
            self.assertTrue(apply_003_sqlite(c2))
            self.assertTrue(apply_004_sqlite(c2))
        finally:
            c2.close()
            if os.path.exists(p2):
                os.remove(p2)

    def test_phase4_41_d1_rejects_incomplete_or_empty_base_schema_without_writes(self):
        """Phase 4.41: Missing base tables or empty/unrelated DB fail preflight with zero writes and no ledger created."""
        import asyncio
        from app.main import Statement, ResultSet
        from migrations.migrate import apply_d1_migrations, preflight_d1_migrations

        class TrackingD1Client:
            def __init__(self, path):
                self.database_id = "ecf93e46-708d-44ca-885f-ffc169f0fce5"
                self.conn = sqlite3.connect(path)
                self.conn.row_factory = sqlite3.Row
                self.batch_calls = 0

            async def execute(self, sql, args=None):
                cur = self.conn.cursor()
                cur.execute(sql, args or [])
                if cur.description is not None:
                    rows = cur.fetchall()
                    cols = list(rows[0].keys()) if rows else []
                    res = ResultSet(cols, [list(r) for r in rows], 0)
                else:
                    res = ResultSet([], [], cur.rowcount)
                cur.close()
                return res

            async def batch(self, stmts):
                self.batch_calls += 1
                raise AssertionError("batch() must not be called when preflight fails")

        async def run_base_checks():
            # 1. Empty / unrelated D1 database
            p_empty = self.db_path + ".empty_d1.db"
            c_empty = sqlite3.connect(p_empty)
            c_empty.execute("CREATE TABLE unrelated_table (id TEXT PRIMARY KEY)")
            c_empty.commit()
            c_empty.close()
            d_empty = TrackingD1Client(p_empty)
            try:
                pre = await preflight_d1_migrations(d_empty, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5")
                self.assertFalse(pre["safe_to_apply"])
                self.assertEqual(pre["pending_migrations"], [])
                self.assertFalse(pre["ledger_exists"])
                self.assertIn("requests", pre["missing_base_tables"])
                with self.assertRaises(RuntimeError):
                    await apply_d1_migrations(d_empty, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5", dry_run=False)
                self.assertEqual(d_empty.batch_calls, 0)
                has_ledger = d_empty.conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'"
                ).fetchone()
                self.assertIsNone(has_ledger)
            finally:
                d_empty.conn.close()
                if os.path.exists(p_empty):
                    os.remove(p_empty)

            # 2. Missing requests table (must NOT make 004 pending!)
            p_noreq = self.db_path + ".noreq_d1.db"
            c_noreq = sqlite3.connect(p_noreq)
            self._create_all_legacy_base_tables(c_noreq, with_token_col=False)
            c_noreq.execute("DROP TABLE requests")
            c_noreq.commit()
            c_noreq.close()
            d_noreq = TrackingD1Client(p_noreq)
            try:
                pre2 = await preflight_d1_migrations(d_noreq, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5")
                self.assertFalse(pre2["safe_to_apply"])
                self.assertEqual(pre2["pending_migrations"], [])
                self.assertEqual(pre2["missing_base_tables"], ["requests"])
                with self.assertRaises(RuntimeError):
                    await apply_d1_migrations(d_noreq, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5", dry_run=False)
                self.assertEqual(d_noreq.batch_calls, 0)
            finally:
                d_noreq.conn.close()
                if os.path.exists(p_noreq):
                    os.remove(p_noreq)

        asyncio.run(run_base_checks())

    def test_phase4_42_recorded_but_damaged_schemas_fail_verification(self):
        """Phase 4.42: Every recorded-but-damaged schema condition must raise RuntimeError without silent repair."""
        import shutil
        from migrations.migrate import (
            apply_001_sqlite,
            apply_002_sqlite,
            apply_003_sqlite,
            apply_004_sqlite,
        )

        # Build a clean baseline DB with all 11 base tables + valid token + request_code
        base_path = self.db_path + ".p442_base.db"
        c = sqlite3.connect(base_path)
        self._create_all_legacy_base_tables(c, with_token_col=False)
        c.execute("INSERT INTO requests (id, student_id, status) VALUES ('req-keep', 's1', 'approved')")
        c.commit()
        c.close()

        applied, backfilled = run_sqlite_migrations(base_path, backfill=True)
        self.assertEqual(applied, [MIGRATION_001, MIGRATION_002, MIGRATION_003, MIGRATION_004])
        self.assertEqual(backfilled, 1)

        # Set a known valid token & request_code to verify preservation
        c = sqlite3.connect(base_path)
        c.execute("UPDATE requests SET verification_token = 'valid-tok-442', request_code = 'REQ-442-1' WHERE id = 'req-keep'")
        c.commit()
        c.close()

        # 1. Valid DB reruns cleanly without changes and preserves valid token/code
        applied_re, backfilled_re = run_sqlite_migrations(base_path, backfill=True)
        self.assertEqual(applied_re, [])
        self.assertEqual(backfilled_re, 0)
        c = sqlite3.connect(base_path)
        row = c.execute("SELECT verification_token, request_code FROM requests WHERE id = 'req-keep'").fetchone()
        self.assertEqual(row, ("valid-tok-442", "REQ-442-1"))
        c.close()

        def clone_and_corrupt(suffix: str, sql_corrupt: str, expected_err_substr: str):
            p = self.db_path + f".{suffix}.db"
            shutil.copyfile(base_path, p)
            cc = sqlite3.connect(p)
            try:
                cc.executescript(sql_corrupt)
                cc.commit()
                with self.assertRaises(RuntimeError) as ctx:
                    run_sqlite_migrations(p, backfill=True)
                self.assertIn(expected_err_substr, str(ctx.exception))
            finally:
                cc.close()
                if os.path.exists(p):
                    os.remove(p)

        # 2. Remove 001 token index while keeping 001 recorded (also verify no silent repair)
        p_001 = self.db_path + ".corrupt_001_idx.db"
        shutil.copyfile(base_path, p_001)
        c1 = sqlite3.connect(p_001)
        c1.execute("DROP INDEX idx_requests_verification_token_unique")
        c1.commit()
        with self.assertRaises(RuntimeError) as ctx1:
            apply_001_sqlite(c1)
        self.assertIn("idx_requests_verification_token_unique", str(ctx1.exception))
        # Must NOT silently recreate the dropped index
        idx_exists = c1.execute(
            "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_requests_verification_token_unique'"
        ).fetchone()
        self.assertIsNone(idx_exists)
        c1.close()
        os.remove(p_001)

        # 3. Remove 003 request_code index while keeping 003 recorded
        clone_and_corrupt(
            "corrupt_003_idx",
            "DROP INDEX idx_requests_request_code_unique;",
            "idx_requests_request_code_unique",
        )

        # 4. Remove profiles.auth_sync_status while keeping 003 recorded
        clone_and_corrupt(
            "corrupt_003_prof",
            "ALTER TABLE profiles DROP COLUMN auth_sync_status;",
            "auth_sync_status",
        )

        # 5. Remove a required column from account_deletion_jobs while keeping 004 recorded
        clone_and_corrupt(
            "corrupt_004_col",
            "ALTER TABLE account_deletion_jobs DROP COLUMN worker_token;",
            "worker_token",
        )

        # 6. Remove each 004 index while keeping 004 recorded
        for idx_name in (
            "idx_account_deletion_jobs_status_next_retry",
            "idx_account_deletion_jobs_profile_id",
            "idx_account_deletion_jobs_active_profile",
        ):
            clone_and_corrupt(
                f"corrupt_004_{idx_name}",
                f"DROP INDEX {idx_name};",
                "Migration 004 verification failed",
            )

        # 7. Insert an empty token after 002 is recorded
        clone_and_corrupt(
            "corrupt_002_empty",
            "INSERT INTO requests (id, student_id, status, verification_token) VALUES ('req-empty', 's2', 'pending', '');",
            "NULL or empty verification_token",
        )

        # 8. Duplicate non-empty request codes while 003 is recorded (with unique index replaced by non-unique)
        p_dup = self.db_path + ".corrupt_003_dupcode.db"
        shutil.copyfile(base_path, p_dup)
        cd = sqlite3.connect(p_dup)
        cd.execute("DROP INDEX idx_requests_request_code_unique")
        cd.execute("CREATE INDEX idx_requests_request_code_unique ON requests(request_code)")
        cd.execute("INSERT INTO requests (id, student_id, status, verification_token, request_code) VALUES ('req-dup', 's3', 'pending', 'tok-dup-ok', 'REQ-442-1')")
        cd.commit()
        with self.assertRaises(RuntimeError) as ctx_dup:
            apply_003_sqlite(cd)
        self.assertIn("Migration 003 verification failed", str(ctx_dup.exception))
        cd.close()
        os.remove(p_dup)

        # 9. Unknown migration version in ledger fails postcondition
        clone_and_corrupt(
            "corrupt_unknown_ver",
            "INSERT INTO schema_migrations (version, applied_at) VALUES ('999_rogue', '2026-01-01');",
            "unknown ledger version",
        )

        if os.path.exists(base_path):
            os.remove(base_path)

    def test_phase4_43_missing_profiles_and_ledger_structure_checks(self):
        """Phase 4.43: Missing profiles table or missing auth_sync_status fails 003 without silent repair; ledger PK/NOT NULL & 002 alias enforced."""
        import shutil

        base_path = self.db_path + ".p443_base.db"
        c = sqlite3.connect(base_path)
        self._create_all_legacy_base_tables(c, with_token_col=False)
        c.execute("INSERT INTO requests (id, student_id, status) VALUES ('r-443', 's1', 'pending')")
        c.commit()
        c.close()

        applied, _ = run_sqlite_migrations(base_path, backfill=True)
        self.assertEqual(applied, [MIGRATION_001, MIGRATION_002, MIGRATION_003, MIGRATION_004])

        # 1. Drop profiles table while keeping all 4 ledger records -> must fail without recreating profiles or altering ledger
        p_noprof = self.db_path + ".p443_noprof.db"
        shutil.copyfile(base_path, p_noprof)
        c1 = sqlite3.connect(p_noprof)
        c1.execute("DROP TABLE profiles")
        c1.commit()
        before_ledger = c1.execute("SELECT version, applied_at FROM schema_migrations ORDER BY version").fetchall()
        c1.close()

        with self.assertRaises(RuntimeError) as ctx1:
            run_sqlite_migrations(p_noprof, backfill=True)
        self.assertIn("profiles table is missing", str(ctx1.exception))

        c1 = sqlite3.connect(p_noprof)
        has_prof = c1.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='profiles'").fetchone()
        self.assertIsNone(has_prof)
        after_ledger = c1.execute("SELECT version, applied_at FROM schema_migrations ORDER BY version").fetchall()
        self.assertEqual(after_ledger, before_ledger)
        c1.close()
        os.remove(p_noprof)

        # 2. profiles exists without auth_sync_status while 003 remains recorded -> fails without repairing
        p_nocol = self.db_path + ".p443_nocol.db"
        shutil.copyfile(base_path, p_nocol)
        c2 = sqlite3.connect(p_nocol)
        c2.execute("ALTER TABLE profiles DROP COLUMN auth_sync_status")
        c2.commit()
        c2.close()

        with self.assertRaises(RuntimeError) as ctx2:
            run_sqlite_migrations(p_nocol, backfill=True)
        self.assertIn("auth_sync_status", str(ctx2.exception))

        c2 = sqlite3.connect(p_nocol)
        prof_cols = {r[1] for r in c2.execute("PRAGMA table_info(profiles)").fetchall()}
        self.assertNotIn("auth_sync_status", prof_cols)
        c2.close()
        os.remove(p_nocol)

        # 3. Legacy 002 alias only is accepted consistently
        p_alias = self.db_path + ".p443_alias.db"
        shutil.copyfile(base_path, p_alias)
        c3 = sqlite3.connect(p_alias)
        c3.execute("UPDATE schema_migrations SET version = '002_backfill_request_verification_tokens' WHERE version = ?", (MIGRATION_002,))
        c3.commit()
        c3.close()
        applied_alias, backfilled_alias = run_sqlite_migrations(p_alias, backfill=True)
        self.assertEqual(applied_alias, [])
        self.assertEqual(backfilled_alias, 0)
        os.remove(p_alias)

        # 4. Ledger missing PRIMARY KEY on version or NOT NULL on applied_at fails
        p_badledger = self.db_path + ".p443_badledger.db"
        shutil.copyfile(base_path, p_badledger)
        c4 = sqlite3.connect(p_badledger)
        c4.executescript(
            """
            CREATE TABLE schema_migrations_bad (version VARCHAR(255), applied_at VARCHAR(255));
            INSERT INTO schema_migrations_bad SELECT version, applied_at FROM schema_migrations;
            DROP TABLE schema_migrations;
            ALTER TABLE schema_migrations_bad RENAME TO schema_migrations;
            """
        )
        c4.commit()
        c4.close()
        with self.assertRaises(RuntimeError) as ctx4:
            run_sqlite_migrations(p_badledger, backfill=True)
        self.assertIn("PRIMARY KEY", str(ctx4.exception))
        os.remove(p_badledger)

        if os.path.exists(base_path):
            os.remove(base_path)

    def test_phase4_44_004_pk_not_null_and_ledger_applied_at_notnull(self):
        """Phase 4.44: Wrong PK on account_deletion_jobs, missing NOT NULL on 004, and nullable schema_migrations.applied_at fail without silent repair."""
        import shutil

        base_path = self.db_path + ".p444_base.db"
        c = sqlite3.connect(base_path)
        self._create_all_legacy_base_tables(c, with_token_col=False)
        c.execute("INSERT INTO requests (id, student_id, status) VALUES ('r-444', 's1', 'pending')")
        c.commit()
        c.close()

        applied, _ = run_sqlite_migrations(base_path, backfill=True)
        self.assertEqual(applied, [MIGRATION_001, MIGRATION_002, MIGRATION_003, MIGRATION_004])

        # 1. Rebuild account_deletion_jobs with profile_id as PRIMARY KEY instead of op_id (keep 004 recorded)
        p_wrong_pk = self.db_path + ".p444_wrongpk.db"
        shutil.copyfile(base_path, p_wrong_pk)
        c1 = sqlite3.connect(p_wrong_pk)
        c1.executescript(
            """
            DROP TABLE account_deletion_jobs;
            CREATE TABLE account_deletion_jobs (
                op_id VARCHAR(255) NOT NULL,
                profile_id VARCHAR(255) PRIMARY KEY,
                firebase_uid VARCHAR(255) NOT NULL DEFAULT '',
                deletion_mode VARCHAR(32) NOT NULL DEFAULT 'delete' CHECK (deletion_mode IN ('delete', 'deactivate')),
                requires_auth_cleanup INTEGER NOT NULL DEFAULT 1,
                requires_firestore_cleanup INTEGER NOT NULL DEFAULT 1,
                auth_done INTEGER NOT NULL DEFAULT 0,
                firestore_done INTEGER NOT NULL DEFAULT 0,
                status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'exhausted')),
                worker_token VARCHAR(255),
                attempts INTEGER NOT NULL DEFAULT 0,
                max_attempts INTEGER NOT NULL DEFAULT 5,
                next_retry_at VARCHAR(255),
                lease_expires_at VARCHAR(255),
                last_error_category VARCHAR(128),
                created_at VARCHAR(255) NOT NULL,
                updated_at VARCHAR(255) NOT NULL
            );
            CREATE INDEX idx_account_deletion_jobs_status_next_retry ON account_deletion_jobs(status, next_retry_at);
            CREATE INDEX idx_account_deletion_jobs_profile_id ON account_deletion_jobs(profile_id);
            CREATE UNIQUE INDEX idx_account_deletion_jobs_active_profile ON account_deletion_jobs(profile_id) WHERE status IN ('pending', 'in_progress');
            """
        )
        c1.commit()
        before_ledger = c1.execute("SELECT version, applied_at FROM schema_migrations ORDER BY version").fetchall()
        c1.close()

        with self.assertRaises(RuntimeError) as ctx1:
            run_sqlite_migrations(p_wrong_pk, backfill=True)
        self.assertIn("PRIMARY KEY must be op_id", str(ctx1.exception))

        c1 = sqlite3.connect(p_wrong_pk)
        pk_after = [r[1] for r in c1.execute("PRAGMA table_info(account_deletion_jobs)").fetchall() if r[5] > 0]
        self.assertEqual(pk_after, ["profile_id"])
        self.assertEqual(c1.execute("SELECT version, applied_at FROM schema_migrations ORDER BY version").fetchall(), before_ledger)
        c1.close()
        os.remove(p_wrong_pk)

        # 2. Remove required NOT NULL constraint on account_deletion_jobs.status while keeping 004 recorded
        p_null_col = self.db_path + ".p444_nullcol.db"
        shutil.copyfile(base_path, p_null_col)
        c2 = sqlite3.connect(p_null_col)
        c2.executescript(
            """
            DROP TABLE account_deletion_jobs;
            CREATE TABLE account_deletion_jobs (
                op_id VARCHAR(255) PRIMARY KEY,
                profile_id VARCHAR(255) NOT NULL,
                firebase_uid VARCHAR(255) NOT NULL DEFAULT '',
                deletion_mode VARCHAR(32) NOT NULL DEFAULT 'delete' CHECK (deletion_mode IN ('delete', 'deactivate')),
                requires_auth_cleanup INTEGER NOT NULL DEFAULT 1,
                requires_firestore_cleanup INTEGER NOT NULL DEFAULT 1,
                auth_done INTEGER NOT NULL DEFAULT 0,
                firestore_done INTEGER NOT NULL DEFAULT 0,
                status VARCHAR(32) DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'exhausted')),
                worker_token VARCHAR(255),
                attempts INTEGER NOT NULL DEFAULT 0,
                max_attempts INTEGER NOT NULL DEFAULT 5,
                next_retry_at VARCHAR(255),
                lease_expires_at VARCHAR(255),
                last_error_category VARCHAR(128),
                created_at VARCHAR(255) NOT NULL,
                updated_at VARCHAR(255) NOT NULL
            );
            CREATE INDEX idx_account_deletion_jobs_status_next_retry ON account_deletion_jobs(status, next_retry_at);
            CREATE INDEX idx_account_deletion_jobs_profile_id ON account_deletion_jobs(profile_id);
            CREATE UNIQUE INDEX idx_account_deletion_jobs_active_profile ON account_deletion_jobs(profile_id) WHERE status IN ('pending', 'in_progress');
            """
        )
        c2.commit()
        c2.close()

        with self.assertRaises(RuntimeError) as ctx2:
            run_sqlite_migrations(p_null_col, backfill=True)
        self.assertIn("missing NOT NULL", str(ctx2.exception))
        os.remove(p_null_col)

        # 3. schema_migrations.applied_at nullable while all migration records remain present
        p_nullable_ledger = self.db_path + ".p444_nulledger.db"
        shutil.copyfile(base_path, p_nullable_ledger)
        c3 = sqlite3.connect(p_nullable_ledger)
        c3.executescript(
            """
            CREATE TABLE schema_migrations_bad (version VARCHAR(255) PRIMARY KEY, applied_at VARCHAR(255));
            INSERT INTO schema_migrations_bad SELECT version, applied_at FROM schema_migrations;
            DROP TABLE schema_migrations;
            ALTER TABLE schema_migrations_bad RENAME TO schema_migrations;
            """
        )
        c3.commit()
        before_l3 = c3.execute("SELECT version, applied_at FROM schema_migrations ORDER BY version").fetchall()
        c3.close()

        with self.assertRaises(RuntimeError) as ctx3:
            run_sqlite_migrations(p_nullable_ledger, backfill=True)
        self.assertIn("applied_at must be NOT NULL", str(ctx3.exception))

        c3 = sqlite3.connect(p_nullable_ledger)
        self.assertEqual(c3.execute("SELECT version, applied_at FROM schema_migrations ORDER BY version").fetchall(), before_l3)
        c3.close()
        os.remove(p_nullable_ledger)

        if os.path.exists(base_path):
            os.remove(base_path)


if __name__ == "__main__":
    unittest.main()

