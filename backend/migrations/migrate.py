"""
Version-tracked, idempotent SQLite migration runner for EI HUB TECH.
Supports local and staging SQLite databases only (does NOT connect to Cloudflare D1 HTTP API;
for Cloudflare D1, execute the SQL in 001_add_request_verification_token.sql manually after
verifying schema_migrations and PRAGMA table_info(requests)).
"""
import argparse
import secrets
import sqlite3
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple


MIGRATION_001 = "001_add_request_verification_token"
MIGRATION_002 = "002_backfill_request_verification_tokens_d1"
MIGRATION_002_LEGACY_ALIAS = "002_backfill_request_verification_tokens"
MIGRATION_003 = "003_add_request_code_and_profile_sync_status"
MIGRATION_004 = "004_add_account_deletion_recovery"
MIGRATION_005 = "005_add_multi_tenant_platform_tables"
MIGRATION_006 = "006_add_tenant_id_and_rebuild_profiles"
MIGRATION_007 = "007_add_tenant_composite_indexes"
MIGRATION_008 = "008_add_phase_b_website_storage_roles"
KNOWN_MIGRATION_VERSIONS = {
    MIGRATION_001,
    MIGRATION_002,
    MIGRATION_002_LEGACY_ALIAS,
    MIGRATION_003,
    MIGRATION_004,
    MIGRATION_005,
    MIGRATION_006,
    MIGRATION_007,
    MIGRATION_008,
}
REQUIRED_BASE_TABLES = frozenset({
    "profiles",
    "components",
    "requests",
    "purchase_orders",
    "notifications",
    "reminder_logs",
    "audit_logs",
    "otp_verifications",
    "suppliers",
    "purchase_invoices",
    "purchase_invoice_items",
})


def _has_002_recorded(recorded_versions: Any) -> bool:
    return MIGRATION_002 in recorded_versions or MIGRATION_002_LEGACY_ALIAS in recorded_versions


def _normalize_sql(sql_text: Optional[str]) -> str:
    return " ".join((sql_text or "").lower().split())


def _ensure_migrations_table(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version VARCHAR(255) PRIMARY KEY,
            applied_at VARCHAR(255) NOT NULL
        )
        """
    )


def _is_applied(conn: sqlite3.Connection, version: str) -> bool:
    cur = conn.execute("SELECT 1 FROM schema_migrations WHERE version = ?", (version,))
    return cur.fetchone() is not None


def _record_applied(conn: sqlite3.Connection, version: str) -> None:
    now = datetime.now(timezone.utc).isoformat()
    conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)",
        (version, now),
    )


def _sqlite_index_sqls(conn: sqlite3.Connection, table_name: str) -> Dict[str, str]:
    rows = conn.execute(
        "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name = ?",
        (table_name,),
    ).fetchall()
    return {r[0]: (r[1] or "") for r in rows}


def _verify_sqlite_001_schema(conn: sqlite3.Connection) -> None:
    req_cols = {row[1] for row in conn.execute("PRAGMA table_info(requests)").fetchall()}
    if "verification_token" not in req_cols:
        raise RuntimeError("Migration 001 verification failed: requests.verification_token column is missing.")
    idx_sqls = _sqlite_index_sqls(conn, "requests")
    if not _has_partial_unique_index(
        idx_sqls, "idx_requests_verification_token_unique", "requests", "verification_token"
    ):
        raise RuntimeError(
            "Migration 001 verification failed: idx_requests_verification_token_unique is missing or has an invalid definition."
        )


def _verify_sqlite_002_schema(conn: sqlite3.Connection) -> None:
    if not _is_applied(conn, MIGRATION_001):
        raise RuntimeError("Migration 002 verification failed: prerequisite 001 is not recorded.")
    _verify_sqlite_001_schema(conn)
    missing = conn.execute(
        "SELECT COUNT(*) FROM requests WHERE verification_token IS NULL OR verification_token = ''"
    ).fetchone()[0]
    if missing != 0:
        raise RuntimeError(
            f"Migration 002 verification failed: {missing} requests still have NULL or empty verification_token."
        )
    dups = conn.execute(
        "SELECT COUNT(*) FROM (SELECT verification_token FROM requests WHERE verification_token IS NOT NULL AND verification_token != '' GROUP BY verification_token HAVING COUNT(*) > 1)"
    ).fetchone()[0]
    if dups != 0:
        raise RuntimeError(f"Migration 002 verification failed: {dups} duplicate non-empty verification tokens exist.")


def _verify_sqlite_003_schema(conn: sqlite3.Connection) -> None:
    req_cols = {row[1] for row in conn.execute("PRAGMA table_info(requests)").fetchall()}
    if "request_code" not in req_cols:
        raise RuntimeError("Migration 003 verification failed: requests.request_code column is missing.")
    idx_sqls = _sqlite_index_sqls(conn, "requests")
    if not _has_partial_unique_index(idx_sqls, "idx_requests_request_code_unique", "requests", "request_code"):
        raise RuntimeError(
            "Migration 003 verification failed: idx_requests_request_code_unique is missing or has an invalid definition."
        )
    prof_table = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='profiles'"
    ).fetchone()
    if not prof_table:
        raise RuntimeError("Migration 003 verification failed: profiles table is missing.")
    prof_cols = {row[1] for row in conn.execute("PRAGMA table_info(profiles)").fetchall()}
    if "auth_sync_status" not in prof_cols:
        raise RuntimeError("Migration 003 verification failed: profiles.auth_sync_status column is missing.")
    dup_codes = conn.execute(
        "SELECT COUNT(*) FROM (SELECT request_code FROM requests WHERE request_code IS NOT NULL AND request_code != '' GROUP BY request_code HAVING COUNT(*) > 1)"
    ).fetchone()[0]
    if dup_codes != 0:
        raise RuntimeError(f"Migration 003 verification failed: {dup_codes} duplicate non-empty request codes exist.")


def _verify_sqlite_004_schema(conn: sqlite3.Connection) -> None:
    tbl_row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='account_deletion_jobs'"
    ).fetchone()
    if not tbl_row:
        raise RuntimeError("Migration 004 verification failed: account_deletion_jobs table is missing.")
    expected_del_cols = {
        "op_id", "profile_id", "firebase_uid", "deletion_mode", "requires_auth_cleanup",
        "requires_firestore_cleanup", "auth_done", "firestore_done", "status", "worker_token",
        "attempts", "max_attempts", "next_retry_at", "lease_expires_at", "last_error_category",
        "created_at", "updated_at",
    }
    col_info = {
        row[1]: {"notnull": int(row[3]), "pk": int(row[5])}
        for row in conn.execute("PRAGMA table_info(account_deletion_jobs)").fetchall()
    }
    del_cols = set(col_info.keys())
    missing_cols = sorted(expected_del_cols - del_cols)
    if missing_cols:
        raise RuntimeError(
            f"Migration 004 verification failed: account_deletion_jobs missing columns {missing_cols}."
        )
    pk_cols = [name for name, info in col_info.items() if info["pk"] > 0]
    if pk_cols != ["op_id"] or col_info["op_id"]["pk"] != 1:
        raise RuntimeError(
            f"Migration 004 verification failed: account_deletion_jobs PRIMARY KEY must be op_id (found {pk_cols})."
        )
    required_not_null = {
        "profile_id", "firebase_uid", "deletion_mode", "requires_auth_cleanup",
        "requires_firestore_cleanup", "auth_done", "firestore_done", "status",
        "attempts", "max_attempts", "created_at", "updated_at",
    }
    missing_not_null = sorted(c for c in required_not_null if col_info[c]["notnull"] != 1)
    if missing_not_null:
        raise RuntimeError(
            f"Migration 004 verification failed: account_deletion_jobs missing NOT NULL on {missing_not_null}."
        )
    tbl_sql = _normalize_sql(tbl_row[0])
    if (
        "check (deletion_mode in ('delete', 'deactivate'))" not in tbl_sql
        and "check(deletion_mode in ('delete', 'deactivate'))" not in tbl_sql
    ) or (
        "check (status in ('pending', 'in_progress', 'completed', 'exhausted'))" not in tbl_sql
        and "check(status in ('pending', 'in_progress', 'completed', 'exhausted'))" not in tbl_sql
    ):
        raise RuntimeError(
            "Migration 004 verification failed: account_deletion_jobs CHECK constraints do not match expected definition."
        )
    del_idx_sqls = _sqlite_index_sqls(conn, "account_deletion_jobs")
    if not _has_expected_del_indexes(del_idx_sqls):
        raise RuntimeError(
            "Migration 004 verification failed: required account_deletion_jobs indexes are missing or invalid."
        )


def _verify_sqlite_ledger_and_postconditions(conn: sqlite3.Connection) -> None:
    col_info = {
        row[1]: {"notnull": int(row[3]), "pk": int(row[5])}
        for row in conn.execute("PRAGMA table_info(schema_migrations)").fetchall()
    }
    if "version" not in col_info or col_info["version"]["pk"] != 1:
        raise RuntimeError(
            "SQLite post-migration verification failed: schema_migrations.version must be PRIMARY KEY."
        )
    if "applied_at" not in col_info or col_info["applied_at"]["notnull"] != 1:
        raise RuntimeError(
            "SQLite post-migration verification failed: schema_migrations.applied_at must be NOT NULL."
        )
    rows = conn.execute("SELECT version, applied_at FROM schema_migrations ORDER BY version").fetchall()
    seen: set = set()
    for ver, applied_at in rows:
        if not applied_at or not str(applied_at).strip():
            raise RuntimeError(
                f"SQLite post-migration verification failed: empty applied_at for migration '{ver}'."
            )
        if ver in seen:
            raise RuntimeError(f"SQLite post-migration verification failed: duplicate ledger version '{ver}'.")
        seen.add(ver)
        if ver not in KNOWN_MIGRATION_VERSIONS:
            raise RuntimeError(f"SQLite post-migration verification failed: unknown ledger version '{ver}'.")
    if MIGRATION_002 in seen and MIGRATION_002_LEGACY_ALIAS in seen:
        raise RuntimeError(
            "SQLite post-migration verification failed: both canonical and legacy 002 versions are recorded."
        )
    if (
        MIGRATION_001 not in seen
        or not _has_002_recorded(seen)
        or MIGRATION_003 not in seen
        or MIGRATION_004 not in seen
    ):
        raise RuntimeError("SQLite post-migration verification failed: not all migrations 001-004 are recorded.")
    _verify_sqlite_001_schema(conn)
    _verify_sqlite_002_schema(conn)
    _verify_sqlite_003_schema(conn)
    _verify_sqlite_004_schema(conn)


def apply_001_sqlite(conn: sqlite3.Connection) -> bool:
    """
    Transactionally and idempotently apply 001_add_request_verification_token on SQLite.
    Acquires BEGIN IMMEDIATE before checking schema_migrations so concurrent runs cannot double-apply.
    Verifies schema even when 001 is already recorded in schema_migrations.
    """
    conn.execute("BEGIN IMMEDIATE")
    try:
        _ensure_migrations_table(conn)
        if _is_applied(conn, MIGRATION_001):
            _verify_sqlite_001_schema(conn)
            conn.commit()
            return False

        cur = conn.execute("PRAGMA table_info(requests)")
        existing_cols = {row[1] for row in cur.fetchall()}

        if "verification_token" not in existing_cols:
            conn.execute("ALTER TABLE requests ADD COLUMN verification_token VARCHAR(255)")

        conn.execute("DROP INDEX IF EXISTS idx_requests_verification_token_unique")
        conn.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_verification_token_unique
            ON requests(verification_token)
            WHERE verification_token IS NOT NULL
              AND verification_token != ''
            """
        )
        _record_applied(conn, MIGRATION_001)
        _verify_sqlite_001_schema(conn)
        conn.commit()
        return True
    except Exception:
        conn.rollback()
        raise


def apply_002_sqlite(conn: sqlite3.Connection) -> Tuple[bool, int]:
    """
    Transactionally and idempotently apply 002_backfill_request_verification_tokens_d1 on SQLite.
    Preserves all existing non-empty verification tokens and verifies zero NULL/empty or duplicate
    tokens remain before recording 002 in schema_migrations.
    """
    conn.execute("BEGIN IMMEDIATE")
    try:
        _ensure_migrations_table(conn)
        if not _is_applied(conn, MIGRATION_001):
            raise RuntimeError("Migration 002 prerequisite missing: 001_add_request_verification_token must be applied first.")
        if _is_applied(conn, MIGRATION_002) or _is_applied(conn, MIGRATION_002_LEGACY_ALIAS):
            _verify_sqlite_002_schema(conn)
            conn.commit()
            return False, 0

        req_cols = {row[1] for row in conn.execute("PRAGMA table_info(requests)").fetchall()}
        if "verification_token" not in req_cols:
            raise RuntimeError("Migration 002 prerequisite missing: requests.verification_token column not found.")

        cur = conn.execute(
            "SELECT id FROM requests WHERE verification_token IS NULL OR verification_token = ''"
        )
        rows = cur.fetchall()
        updated = 0
        for (req_id,) in rows:
            token = secrets.token_urlsafe(24)
            conn.execute(
                "UPDATE requests SET verification_token = ? WHERE id = ? AND (verification_token IS NULL OR verification_token = '')",
                (token, req_id),
            )
            updated += 1

        remaining = conn.execute(
            "SELECT COUNT(*) FROM requests WHERE verification_token IS NULL OR verification_token = ''"
        ).fetchone()[0]
        if remaining != 0:
            raise RuntimeError(f"Migration 002 verification failed: {remaining} NULL/empty tokens remain.")

        dups = conn.execute(
            "SELECT COUNT(*) FROM (SELECT verification_token FROM requests WHERE verification_token IS NOT NULL AND verification_token != '' GROUP BY verification_token HAVING COUNT(*) > 1)"
        ).fetchone()[0]
        if dups != 0:
            raise RuntimeError(f"Migration 002 verification failed: {dups} duplicate non-empty tokens exist.")

        _record_applied(conn, MIGRATION_002)
        _verify_sqlite_002_schema(conn)
        conn.commit()
        return True, updated
    except Exception:
        conn.rollback()
        raise


def backfill_request_tokens_sqlite(conn: sqlite3.Connection) -> int:
    """Transactionally assign unique cryptographic verification tokens to legacy requests lacking one."""
    _, updated = apply_002_sqlite(conn)
    return updated


def apply_003_sqlite(conn: sqlite3.Connection) -> bool:
    """
    Transactionally and idempotently apply 003_add_request_code_and_profile_sync_status on SQLite.
    Independently verifies that 001 and 002 are applied and verified before proceeding.
    """
    conn.execute("BEGIN IMMEDIATE")
    try:
        _ensure_migrations_table(conn)
        if not _is_applied(conn, MIGRATION_001) or not (
            _is_applied(conn, MIGRATION_002) or _is_applied(conn, MIGRATION_002_LEGACY_ALIAS)
        ):
            raise RuntimeError(
                "Migration 003 prerequisite missing: 001 and 002 must be applied and recorded first."
            )

        req_cols = {row[1] for row in conn.execute("PRAGMA table_info(requests)").fetchall()}
        if "verification_token" not in req_cols:
            raise RuntimeError("Migration 003 prerequisite missing: requests.verification_token column not found.")
        missing_tokens = conn.execute(
            "SELECT COUNT(*) FROM requests WHERE verification_token IS NULL OR verification_token = ''"
        ).fetchone()[0]
        if missing_tokens != 0:
            raise RuntimeError(
                f"Migration 003 prerequisite failed: {missing_tokens} requests still lack verification_token."
            )

        if _is_applied(conn, MIGRATION_003):
            _verify_sqlite_003_schema(conn)
            conn.commit()
            return False

        if "request_code" not in req_cols:
            conn.execute("ALTER TABLE requests ADD COLUMN request_code VARCHAR(255)")

        conn.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_request_code_unique
            ON requests(request_code)
            WHERE request_code IS NOT NULL
              AND request_code != ''
            """
        )

        prof_table = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='profiles'"
        ).fetchone()
        if prof_table:
            prof_cols = {row[1] for row in conn.execute("PRAGMA table_info(profiles)").fetchall()}
            if "auth_sync_status" not in prof_cols:
                conn.execute("ALTER TABLE profiles ADD COLUMN auth_sync_status VARCHAR(64)")

        _record_applied(conn, MIGRATION_003)
        _verify_sqlite_003_schema(conn)
        conn.commit()
        return True
    except Exception:
        conn.rollback()
        raise


def apply_004_sqlite(conn: sqlite3.Connection) -> bool:
    """
    Transactionally and idempotently apply 004_add_account_deletion_recovery on SQLite.
    Independently verifies that 001, 002, and 003 are applied and recorded before proceeding.
    """
    conn.execute("BEGIN IMMEDIATE")
    try:
        _ensure_migrations_table(conn)
        if (
            not _is_applied(conn, MIGRATION_001)
            or not (_is_applied(conn, MIGRATION_002) or _is_applied(conn, MIGRATION_002_LEGACY_ALIAS))
            or not _is_applied(conn, MIGRATION_003)
        ):
            raise RuntimeError(
                "Migration 004 prerequisite missing: 001, 002, and 003 must be applied and recorded first."
            )

        if _is_applied(conn, MIGRATION_004):
            _verify_sqlite_004_schema(conn)
            conn.commit()
            return False

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS account_deletion_jobs (
                op_id VARCHAR(255) PRIMARY KEY,
                profile_id VARCHAR(255) NOT NULL,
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
            )
            """
        )
        conn.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_account_deletion_jobs_status_next_retry
            ON account_deletion_jobs(status, next_retry_at)
            """
        )
        conn.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_account_deletion_jobs_profile_id
            ON account_deletion_jobs(profile_id)
            """
        )
        conn.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_account_deletion_jobs_active_profile
            ON account_deletion_jobs(profile_id)
            WHERE status IN ('pending', 'in_progress')
            """
        )
        _record_applied(conn, MIGRATION_004)
        _verify_sqlite_004_schema(conn)
        conn.commit()
        return True
    except Exception:
        conn.rollback()
        raise


def run_sqlite_migrations(db_path: str, backfill: bool = False) -> Tuple[List[str], int]:
    if not isinstance(db_path, str) or not db_path.strip():
        raise ValueError("A valid local/staging SQLite file path is required.")
    normalized = db_path.strip().lower()
    if normalized.startswith(("http://", "https://", "d1://", "cloudflare://")):
        raise ValueError("migrate.py supports local/staging SQLite databases only and cannot connect to Cloudflare D1.")
    conn = sqlite3.connect(db_path)
    try:
        applied: List[str] = []
        if apply_001_sqlite(conn):
            applied.append(MIGRATION_001)
        applied_002, backfilled = apply_002_sqlite(conn)
        if applied_002:
            applied.append(MIGRATION_002)
        if apply_003_sqlite(conn):
            applied.append(MIGRATION_003)
        if apply_004_sqlite(conn):
            applied.append(MIGRATION_004)

        # Post-migration schema & ledger consistency check before returning success
        _verify_sqlite_ledger_and_postconditions(conn)
        return applied, backfilled
    finally:
        conn.close()


def _rows_to_dicts(res: Any) -> List[Dict[str, Any]]:
    cols = getattr(res, "columns", None) or []
    rows = getattr(res, "rows", None) or []
    return [dict(zip(cols, row)) for row in rows]


async def verify_target_database_identity(db_client: Any, expected_database_id: Optional[str] = None) -> str:
    """
    Verify the target D1/SQLite database identity before any migration inspection or execution.
    Remote/non-local D1 clients MUST supply a non-empty expected_database_id matching db_client.database_id;
    the 'local-sqlite' fallback is strictly restricted to local SQLite clients.
    """
    is_local = bool(getattr(db_client, "is_local_sqlite", False)) or type(db_client).__name__ == "SQLiteD1Client"
    raw_actual_id = getattr(db_client, "database_id", None)
    actual_id = str(raw_actual_id).strip() if isinstance(raw_actual_id, str) and raw_actual_id.strip() else None
    expected_id = expected_database_id.strip() if isinstance(expected_database_id, str) and expected_database_id.strip() else None

    if not is_local:
        if not expected_id:
            raise RuntimeError(
                "Target database identity verification failed: expected_database_id is required for remote D1 execution."
            )
        if not actual_id:
            raise RuntimeError(
                "Target database identity verification failed: target D1 client does not expose a database_id."
            )
        if actual_id != expected_id:
            raise RuntimeError(
                f"Target database identity mismatch: expected '{expected_id}', got '{actual_id}'."
            )
        return actual_id

    resolved_local_id = actual_id or "local-sqlite"
    if expected_id and resolved_local_id != expected_id:
        raise RuntimeError(
            f"Target database identity mismatch: expected '{expected_id}', got '{resolved_local_id}'."
        )
    return resolved_local_id


async def inspect_d1_schema_and_ledger(db_client: Any) -> Dict[str, Any]:
    """Read-only inspection of D1/SQLite tables, columns, index definitions, duplicates, and schema_migrations."""
    tbl_res = await db_client.execute(
        "SELECT name FROM sqlite_master WHERE type='table'",
        [],
    )
    tables = {r["name"] for r in _rows_to_dicts(tbl_res)}
    ledger_exists = "schema_migrations" in tables
    ledger_cols: set = set()
    recorded_versions: List[str] = []
    duplicate_ledger_versions: List[str] = []
    unknown_ledger_versions: List[str] = []
    if ledger_exists:
        ledger_cols = {
            r["name"] for r in _rows_to_dicts(await db_client.execute("PRAGMA table_info(schema_migrations)", []))
        }
        if "version" in ledger_cols:
            mig_res = await db_client.execute(
                "SELECT version FROM schema_migrations ORDER BY version",
                [],
            )
            seen_versions: set = set()
            for row in _rows_to_dicts(mig_res):
                ver = row["version"]
                if ver in seen_versions and ver not in duplicate_ledger_versions:
                    duplicate_ledger_versions.append(ver)
                seen_versions.add(ver)
                recorded_versions.append(ver)
                if ver not in KNOWN_MIGRATION_VERSIONS and ver not in unknown_ledger_versions:
                    unknown_ledger_versions.append(ver)

    req_cols: set = set()
    req_indexes: set = set()
    req_index_sqls: Dict[str, str] = {}
    dup_tokens = 0
    dup_codes = 0
    missing_tokens_count = 0
    if "requests" in tables:
        req_cols = {r["name"] for r in _rows_to_dicts(await db_client.execute("PRAGMA table_info(requests)", []))}
        req_indexes = {r["name"] for r in _rows_to_dicts(await db_client.execute("PRAGMA index_list(requests)", []))}
        idx_sql_rows = _rows_to_dicts(
            await db_client.execute(
                "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='requests'",
                [],
            )
        )
        req_index_sqls = {r["name"]: (r.get("sql") or "") for r in idx_sql_rows}
        if "verification_token" in req_cols:
            mt_res = await db_client.execute(
                "SELECT COUNT(*) AS cnt FROM requests WHERE verification_token IS NULL OR verification_token = ''",
                [],
            )
            mt_rows = _rows_to_dicts(mt_res)
            missing_tokens_count = int(mt_rows[0]["cnt"]) if mt_rows else 0
            dt_res = await db_client.execute(
                "SELECT COUNT(*) AS cnt FROM (SELECT verification_token FROM requests WHERE verification_token IS NOT NULL AND verification_token != '' GROUP BY verification_token HAVING COUNT(*) > 1)",
                [],
            )
            dt_rows = _rows_to_dicts(dt_res)
            dup_tokens = int(dt_rows[0]["cnt"]) if dt_rows else 0
        if "request_code" in req_cols:
            dc_res = await db_client.execute(
                "SELECT COUNT(*) AS cnt FROM (SELECT request_code FROM requests WHERE request_code IS NOT NULL AND request_code != '' GROUP BY request_code HAVING COUNT(*) > 1)",
                [],
            )
            dc_rows = _rows_to_dicts(dc_res)
            dup_codes = int(dc_rows[0]["cnt"]) if dc_rows else 0

    prof_cols: set = set()
    if "profiles" in tables:
        prof_cols = {r["name"] for r in _rows_to_dicts(await db_client.execute("PRAGMA table_info(profiles)", []))}

    del_cols: set = set()
    del_indexes: set = set()
    del_index_sqls: Dict[str, str] = {}
    if "account_deletion_jobs" in tables:
        del_cols = {
            r["name"] for r in _rows_to_dicts(await db_client.execute("PRAGMA table_info(account_deletion_jobs)", []))
        }
        del_indexes = {
            r["name"] for r in _rows_to_dicts(await db_client.execute("PRAGMA index_list(account_deletion_jobs)", []))
        }
        del_sql_rows = _rows_to_dicts(
            await db_client.execute(
                "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='account_deletion_jobs'",
                [],
            )
        )
        del_index_sqls = {r["name"]: (r.get("sql") or "") for r in del_sql_rows}

    return {
        "tables": tables,
        "ledger_exists": ledger_exists,
        "ledger_cols": ledger_cols,
        "recorded_versions": recorded_versions,
        "duplicate_ledger_versions": duplicate_ledger_versions,
        "unknown_ledger_versions": unknown_ledger_versions,
        "req_cols": req_cols,
        "req_indexes": req_indexes,
        "req_index_sqls": req_index_sqls,
        "prof_cols": prof_cols,
        "del_cols": del_cols,
        "del_indexes": del_indexes,
        "del_index_sqls": del_index_sqls,
        "missing_tokens_count": missing_tokens_count,
        "dup_tokens": dup_tokens,
        "dup_codes": dup_codes,
    }


def _has_partial_unique_index(index_sqls: Dict[str, str], index_name: str, table_name: str, column_name: str) -> bool:
    sql_norm = _normalize_sql(index_sqls.get(index_name))
    return (
        "create unique index" in sql_norm
        and f"on {table_name.lower()}({column_name.lower()})" in sql_norm
        and f"{column_name.lower()} is not null" in sql_norm
        and f"{column_name.lower()} != ''" in sql_norm
    )


def _has_expected_del_indexes(del_index_sqls: Dict[str, str]) -> bool:
    s1 = _normalize_sql(del_index_sqls.get("idx_account_deletion_jobs_status_next_retry"))
    s2 = _normalize_sql(del_index_sqls.get("idx_account_deletion_jobs_profile_id"))
    s3 = _normalize_sql(del_index_sqls.get("idx_account_deletion_jobs_active_profile"))
    return (
        "create index" in s1
        and "on account_deletion_jobs(status, next_retry_at)" in s1
        and "create index" in s2
        and "on account_deletion_jobs(profile_id)" in s2
        and "create unique index" in s3
        and "on account_deletion_jobs(profile_id)" in s3
        and "where status in ('pending', 'in_progress')" in s3
    )


async def preflight_d1_migrations(
    db_client: Any,
    expected_database_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Produce a deterministic read-only preflight report for D1 migrations 001-004.
    Detects missing/corrupt ledger, partial migrations, wrong index definitions, duplicate keys, and missing backfills.
    """
    db_id = await verify_target_database_identity(db_client, expected_database_id)
    snap = await inspect_d1_schema_and_ledger(db_client)
    recorded = set(snap["recorded_versions"])
    has_002 = _has_002_recorded(recorded)
    inconsistencies: List[str] = []

    missing_base_tables = sorted(REQUIRED_BASE_TABLES - snap["tables"])
    if missing_base_tables:
        inconsistencies.append(
            f"Incomplete or unrelated base schema: missing required application tables {missing_base_tables}."
        )

    if snap["ledger_exists"] and not {"version", "applied_at"}.issubset(snap["ledger_cols"]):
        inconsistencies.append("schema_migrations table is missing required columns (version, applied_at).")
    if snap["duplicate_ledger_versions"]:
        inconsistencies.append(f"Duplicate migration versions in schema_migrations: {snap['duplicate_ledger_versions']}")
    if snap["unknown_ledger_versions"]:
        inconsistencies.append(f"Unknown migration versions in schema_migrations: {snap['unknown_ledger_versions']}")

    if snap["dup_tokens"] > 0:
        inconsistencies.append("Duplicate non-empty requests.verification_token values block unique index creation.")
    if snap["dup_codes"] > 0:
        inconsistencies.append("Duplicate non-empty requests.request_code values block unique index creation.")

    # Check 001 consistency (including exact partial unique index definition)
    has_001_schema = (
        "verification_token" in snap["req_cols"]
        and _has_partial_unique_index(
            snap["req_index_sqls"], "idx_requests_verification_token_unique", "requests", "verification_token"
        )
    )
    if MIGRATION_001 in recorded and not has_001_schema:
        inconsistencies.append(
            "Ledger records 001 as applied, but requests.verification_token or its partial unique index definition is missing/invalid."
        )
    elif MIGRATION_001 not in recorded and (
        "verification_token" in snap["req_cols"] or "idx_requests_verification_token_unique" in snap["req_indexes"]
    ):
        inconsistencies.append("Partial or unrecorded 001 schema detected without 001 ledger entry; manual review required.")

    # Check 002 consistency
    if has_002:
        if MIGRATION_001 not in recorded:
            inconsistencies.append("Ledger records 002 as applied, but prerequisite 001 is not recorded.")
        elif "verification_token" not in snap["req_cols"]:
            inconsistencies.append("Ledger records 002 as applied, but requests.verification_token is missing.")
        elif snap["missing_tokens_count"] > 0:
            inconsistencies.append(
                f"Ledger records 002 as applied, but {snap['missing_tokens_count']} requests still have NULL or empty verification_token."
            )

    # Check 003 consistency (including exact partial unique index definition)
    has_003_schema = (
        "request_code" in snap["req_cols"]
        and _has_partial_unique_index(
            snap["req_index_sqls"], "idx_requests_request_code_unique", "requests", "request_code"
        )
        and "auth_sync_status" in snap["prof_cols"]
    )
    if MIGRATION_003 in recorded:
        if not has_003_schema:
            inconsistencies.append(
                "Ledger records 003 as applied, but request_code, its partial unique index definition, or profiles.auth_sync_status is missing/invalid."
            )
        if MIGRATION_001 not in recorded or not has_002:
            inconsistencies.append("Ledger records 003 as applied, but prerequisite migrations (001/002) are not recorded.")
    elif MIGRATION_003 not in recorded and (
        "request_code" in snap["req_cols"]
        or "idx_requests_request_code_unique" in snap["req_indexes"]
        or "auth_sync_status" in snap["prof_cols"]
    ):
        inconsistencies.append("Partial or unrecorded 003 schema detected without 003 ledger entry; manual review required.")

    # Check 004 consistency (including exact index definitions)
    expected_del_cols = {
        "op_id", "profile_id", "firebase_uid", "deletion_mode", "requires_auth_cleanup",
        "requires_firestore_cleanup", "auth_done", "firestore_done", "status", "worker_token",
        "attempts", "max_attempts", "next_retry_at", "lease_expires_at", "last_error_category",
        "created_at", "updated_at",
    }
    has_004_schema = (
        "account_deletion_jobs" in snap["tables"]
        and expected_del_cols.issubset(snap["del_cols"])
        and _has_expected_del_indexes(snap["del_index_sqls"])
    )
    if MIGRATION_004 in recorded:
        if not has_004_schema:
            inconsistencies.append(
                "Ledger records 004 as applied, but account_deletion_jobs table, columns, or index definitions are incomplete/invalid."
            )
        if MIGRATION_001 not in recorded or not has_002 or MIGRATION_003 not in recorded:
            inconsistencies.append("Ledger records 004 as applied, but prerequisite migrations (001/002/003) are not recorded.")
    elif MIGRATION_004 not in recorded and "account_deletion_jobs" in snap["tables"]:
        inconsistencies.append("account_deletion_jobs table exists without 004 ledger entry; manual review required.")

    pending: List[str] = []
    if not inconsistencies:
        if MIGRATION_001 not in recorded:
            pending.append(MIGRATION_001)
        if not has_002 and (MIGRATION_001 in recorded or MIGRATION_001 in pending):
            pending.append(MIGRATION_002)
        if (
            MIGRATION_003 not in recorded
            and (MIGRATION_001 in recorded or MIGRATION_001 in pending)
            and (has_002 or MIGRATION_002 in pending)
        ):
            pending.append(MIGRATION_003)
        if (
            MIGRATION_004 not in recorded
            and (MIGRATION_001 in recorded or MIGRATION_001 in pending)
            and (has_002 or MIGRATION_002 in pending)
            and (MIGRATION_003 in recorded or MIGRATION_003 in pending)
        ):
            pending.append(MIGRATION_004)

    return {
        "database_id": db_id,
        "ledger_exists": snap["ledger_exists"],
        "missing_base_tables": missing_base_tables,
        "recorded_versions": snap["recorded_versions"],
        "missing_tokens_count": snap["missing_tokens_count"],
        "inconsistencies": inconsistencies,
        "pending_migrations": pending,
        "safe_to_apply": len(inconsistencies) == 0,
    }


async def _recheck_d1_prerequisites(db_client: Any, version: str) -> None:
    """Recheck base schema and prior migration prerequisites immediately before applying a migration."""
    snap = await inspect_d1_schema_and_ledger(db_client)
    missing_base = sorted(REQUIRED_BASE_TABLES - snap["tables"])
    if missing_base:
        raise RuntimeError(f"Prerequisite check failed before {version}: missing base tables {missing_base}.")
    recorded = set(snap["recorded_versions"])
    has_002 = _has_002_recorded(recorded)
    if version == MIGRATION_002:
        if MIGRATION_001 not in recorded or "verification_token" not in snap["req_cols"]:
            raise RuntimeError("Prerequisite check failed before 002: 001 must be applied and recorded first.")
    elif version == MIGRATION_003:
        if MIGRATION_001 not in recorded or not has_002 or snap["missing_tokens_count"] > 0:
            raise RuntimeError("Prerequisite check failed before 003: 001 and 002 must be applied and verified first.")
    elif version == MIGRATION_004:
        if (
            MIGRATION_001 not in recorded
            or not has_002
            or MIGRATION_003 not in recorded
            or "request_code" not in snap["req_cols"]
            or "auth_sync_status" not in snap["prof_cols"]
        ):
            raise RuntimeError("Prerequisite check failed before 004: 001, 002, and 003 must be applied and verified first.")


async def apply_d1_migrations(
    db_client: Any,
    expected_database_id: Optional[str] = None,
    dry_run: bool = True,
) -> Dict[str, Any]:
    """
    D1-compatible migration runner. Defaults to dry_run=True.
    Applies 001 -> 002 -> 003 -> 004 in strict order and refuses execution on any preflight failure.
    """
    from app.main import Statement

    preflight = await preflight_d1_migrations(db_client, expected_database_id=expected_database_id)
    if not preflight["safe_to_apply"]:
        raise RuntimeError(f"Migration preflight failed: {preflight['inconsistencies']}")
    if dry_run or not preflight["pending_migrations"]:
        return {**preflight, "applied_now": [], "dry_run": dry_run}

    applied_now: List[str] = []
    ledger_ddl = """
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version VARCHAR(255) PRIMARY KEY,
            applied_at VARCHAR(255) NOT NULL
        )
    """

    for version in preflight["pending_migrations"]:
        await _recheck_d1_prerequisites(db_client, version)
        if version == MIGRATION_002:
            missing_rows = _rows_to_dicts(
                await db_client.execute(
                    "SELECT id FROM requests WHERE verification_token IS NULL OR verification_token = ''",
                    [],
                )
            )
            batch_size = 50
            for idx in range(0, len(missing_rows), batch_size):
                chunk = missing_rows[idx : idx + batch_size]
                chunk_stmts = [
                    Statement(
                        "UPDATE requests SET verification_token = ? WHERE id = ? AND (verification_token IS NULL OR verification_token = '')",
                        [secrets.token_urlsafe(24), row["id"]],
                    )
                    for row in chunk
                ]
                res = await db_client.batch(chunk_stmts)
                if not res or len(res) != len(chunk_stmts):
                    raise RuntimeError("Migration 002 backfill batch did not return expected statement results.")

            rem_rows = _rows_to_dicts(
                await db_client.execute(
                    "SELECT COUNT(*) AS cnt FROM requests WHERE verification_token IS NULL OR verification_token = ''",
                    [],
                )
            )
            remaining = int(rem_rows[0]["cnt"]) if rem_rows else 0
            if remaining != 0:
                raise RuntimeError(f"Migration 002 verification failed: {remaining} NULL/empty tokens remain.")

            dup_rows = _rows_to_dicts(
                await db_client.execute(
                    "SELECT COUNT(*) AS cnt FROM (SELECT verification_token FROM requests WHERE verification_token IS NOT NULL AND verification_token != '' GROUP BY verification_token HAVING COUNT(*) > 1)",
                    [],
                )
            )
            dups = int(dup_rows[0]["cnt"]) if dup_rows else 0
            if dups != 0:
                raise RuntimeError(f"Migration 002 verification failed: {dups} duplicate non-empty tokens exist.")

            record_stmts = [
                Statement(ledger_ddl, []),
                Statement(
                    "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)",
                    [MIGRATION_002, datetime.now(timezone.utc).isoformat()],
                ),
            ]
            rec_res = await db_client.batch(record_stmts)
            if not rec_res or len(rec_res) != len(record_stmts):
                raise RuntimeError("Migration 002 ledger recording did not return expected statement results.")
            applied_now.append(MIGRATION_002)
            continue

        stmts: List[Any] = [Statement(ledger_ddl, [])]
        if version == MIGRATION_001:
            stmts.extend([
                Statement("ALTER TABLE requests ADD COLUMN verification_token VARCHAR(255)", []),
                Statement(
                    "CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_verification_token_unique ON requests(verification_token) WHERE verification_token IS NOT NULL AND verification_token != ''",
                    [],
                ),
            ])
        elif version == MIGRATION_003:
            stmts.extend([
                Statement("ALTER TABLE requests ADD COLUMN request_code VARCHAR(255)", []),
                Statement(
                    "CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_request_code_unique ON requests(request_code) WHERE request_code IS NOT NULL AND request_code != ''",
                    [],
                ),
                Statement("ALTER TABLE profiles ADD COLUMN auth_sync_status TEXT", []),
            ])
        elif version == MIGRATION_004:
            stmts.extend([
                Statement(
                    """
                    CREATE TABLE IF NOT EXISTS account_deletion_jobs (
                        op_id VARCHAR(255) PRIMARY KEY,
                        profile_id VARCHAR(255) NOT NULL,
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
                    )
                    """,
                    [],
                ),
                Statement(
                    "CREATE INDEX IF NOT EXISTS idx_account_deletion_jobs_status_next_retry ON account_deletion_jobs(status, next_retry_at)",
                    [],
                ),
                Statement(
                    "CREATE INDEX IF NOT EXISTS idx_account_deletion_jobs_profile_id ON account_deletion_jobs(profile_id)",
                    [],
                ),
                Statement(
                    "CREATE UNIQUE INDEX IF NOT EXISTS idx_account_deletion_jobs_active_profile ON account_deletion_jobs(profile_id) WHERE status IN ('pending', 'in_progress')",
                    [],
                ),
            ])
        stmts.append(
            Statement(
                "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)",
                [version, datetime.now(timezone.utc).isoformat()],
            )
        )
        res = await db_client.batch(stmts)
        if not res or len(res) != len(stmts):
            raise RuntimeError(f"Migration '{version}' batch did not return expected statement results.")
        applied_now.append(version)

    post_check = await preflight_d1_migrations(db_client, expected_database_id=expected_database_id)
    post_recorded = set(post_check["recorded_versions"])
    if (
        not post_check["safe_to_apply"]
        or post_check["pending_migrations"]
        or post_check["missing_tokens_count"] != 0
        or MIGRATION_001 not in post_recorded
        or not _has_002_recorded(post_recorded)
        or MIGRATION_003 not in post_recorded
        or MIGRATION_004 not in post_recorded
    ):
        raise RuntimeError(f"Post-migration verification failed: {post_check}")
    return {**post_check, "applied_now": applied_now, "dry_run": False}


def apply_phase_a_tenant_migrations_sqlite(conn: sqlite3.Connection) -> List[str]:
    """
    Apply Phase A multi-tenant migrations 005 -> 006 -> 007 on an isolated SQLite DB
    where 001-004 are already applied. Preserves all profiles, requests, and historical password_resets.
    """
    import os as _os

    if _is_applied(conn, MIGRATION_005) and _is_applied(conn, MIGRATION_006) and _is_applied(conn, MIGRATION_007):
        idx_names = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index'").fetchall()}
        if (
            "idx_requests_tenant_verification_token_unique" in idx_names
            and "idx_requests_tenant_request_code_unique" in idx_names
            and "idx_profiles_tenant_email" in idx_names
        ):
            return []

    _verify_sqlite_ledger_and_postconditions(conn)
    mig_dir = _os.path.dirname(_os.path.abspath(__file__))
    applied: List[str] = []
    files = [
        (MIGRATION_005, "005_add_multi_tenant_platform_tables.sql"),
        (MIGRATION_006, "006_add_tenant_id_and_rebuild_profiles.sql"),
        (MIGRATION_007, "007_add_tenant_composite_indexes.sql"),
    ]
    for ver, fname in files:
        if _is_applied(conn, ver):
            continue
        with open(_os.path.join(mig_dir, fname), "r", encoding="utf-8") as f:
            sql_script = f.read()
        # Handle optional username column if absent on legacy profiles table
        if ver == MIGRATION_006:
            prof_cols = {r[1] for r in conn.execute("PRAGMA table_info(profiles)").fetchall()}
            if "username" not in prof_cols:
                conn.execute("ALTER TABLE profiles ADD COLUMN username VARCHAR(255)")
            has_pw_resets = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='password_resets'"
            ).fetchone()
            if not has_pw_resets:
                conn.execute(
                    "CREATE TABLE IF NOT EXISTS password_resets (email TEXT PRIMARY KEY, token TEXT NOT NULL, expires_at TEXT NOT NULL)"
                )
        conn.executescript(sql_script)
        applied.append(ver)
    return applied


def apply_phase_b_migrations_sqlite(conn: sqlite3.Connection) -> List[str]:
    """
    Apply Phase B migration 008 on an isolated SQLite DB where 001-007 are already applied.
    Idempotent and preserves all existing tenant and domain data.
    """
    import os as _os

    if _is_applied(conn, MIGRATION_008):
        return []
    mig_dir = _os.path.dirname(_os.path.abspath(__file__))
    with open(_os.path.join(mig_dir, "008_add_phase_b_website_storage_roles.sql"), "r", encoding="utf-8") as f:
        sql_script = f.read()
    conn.executescript(sql_script)
    return [MIGRATION_008]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="EI HUB TECH versioned SQLite migration runner (local/staging SQLite only)")
    parser.add_argument("--sqlite-path", default="backend/test_database.db", help="Path to local SQLite DB")
    parser.add_argument("--backfill", action="store_true", help="Backfill missing verification_token values")
    args = parser.parse_args()

    applied_versions, backfilled_count = run_sqlite_migrations(args.sqlite_path, backfill=args.backfill)
    print(f"Applied migrations: {applied_versions or 'none (already up to date)'}")
    if args.backfill:
        print(f"Backfilled legacy requests: {backfilled_count}")
