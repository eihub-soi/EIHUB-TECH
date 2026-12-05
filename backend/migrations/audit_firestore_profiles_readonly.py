"""
READ-ONLY Firestore vs D1/SQLite Profile Compatibility Audit Script.

NEVER modifies, creates, renames, or deletes any Firestore or D1/SQLite documents.
Compares Firestore `profiles` collection documents against D1/SQLite `profiles` records
and reports errors, warnings, and informational counts using masked/hashed identifiers
(never prints emails, names, phone numbers, credentials, or tokens).

Environment variables (one of):
  - FIREBASE_CREDENTIALS (JSON string)
  - FIREBASE_SERVICE_ACCOUNT_JSON (JSON string)
  - FIREBASE_SERVICE_ACCOUNT_JSON_PATH (path to service account JSON file)

Usage (read-only):
  python backend/migrations/audit_firestore_profiles_readonly.py --sqlite-path <path>
"""
import argparse
import hashlib
import json
import os
import sqlite3
from collections import defaultdict
from typing import Any, Dict, List, Optional


def _mask_id(value: Optional[str]) -> str:
    """Return a deterministic masked + hashed identifier so raw UIDs/IDs are not exposed."""
    raw = (value or "").strip()
    if not raw:
        return ""
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]
    if len(raw) > 6:
        return f"{raw[:2]}***{raw[-2:]}#{digest}"
    return f"***#{digest}"


def _norm_bool(value: Any) -> Optional[bool]:
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        low = value.strip().lower()
        if low in ("1", "true", "yes"):
            return True
        if low in ("0", "false", "no"):
            return False
    return bool(value)


def _norm_role(value: Any) -> str:
    return str(value or "").strip().lower()


def _init_firestore_client():
    try:
        import firebase_admin
        from firebase_admin import credentials, firestore
    except ImportError as exc:
        raise RuntimeError("firebase_admin is required to run the Firestore read-only audit.") from exc

    if not firebase_admin._apps:
        cred_json = os.environ.get("FIREBASE_CREDENTIALS") or os.environ.get("FIREBASE_SERVICE_ACCOUNT_JSON")
        if cred_json:
            cred = credentials.Certificate(json.loads(cred_json))
            firebase_admin.initialize_app(cred)
        else:
            cred_path = os.environ.get("FIREBASE_SERVICE_ACCOUNT_JSON_PATH")
            if not cred_path or not os.path.exists(cred_path):
                raise RuntimeError("Firebase Admin credentials not configured for read-only audit.")
            firebase_admin.initialize_app(credentials.Certificate(cred_path))

    return firestore.client()


def _load_d1_profiles_readonly(sqlite_path: str) -> List[tuple]:
    """Validate and read profiles from a local read-only SQLite export of D1 BEFORE contacting Firestore."""
    if not isinstance(sqlite_path, str) or not sqlite_path.strip():
        raise ValueError("A non-empty --sqlite-path to a D1/SQLite snapshot is required.")
    if not os.path.exists(sqlite_path) or not os.path.isfile(sqlite_path):
        raise FileNotFoundError(f"SQLite snapshot not found: {sqlite_path}")

    conn = sqlite3.connect(f"file:{sqlite_path}?mode=ro", uri=True)
    try:
        has_profiles = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='profiles'"
        ).fetchone()
        if not has_profiles:
            raise ValueError("SQLite snapshot is missing required 'profiles' table.")

        cols = {row[1] for row in conn.execute("PRAGMA table_info(profiles)").fetchall()}
        required_cols = {"id", "firebase_uid", "role", "is_active"}
        missing_cols = required_cols - cols
        if missing_cols:
            raise ValueError(
                f"SQLite 'profiles' table is missing required columns: {', '.join(sorted(missing_cols))}"
            )

        return conn.execute("SELECT id, firebase_uid, role, is_active FROM profiles").fetchall()
    finally:
        conn.close()


def audit_profiles_readonly(sqlite_path: str, fs_client: Any = None) -> Dict[str, Any]:
    rows = _load_d1_profiles_readonly(sqlite_path)

    if fs_client is None:
        fs_client = _init_firestore_client()

    fs_docs = list(fs_client.collection("profiles").stream())
    fs_by_doc_id: Dict[str, Dict[str, Any]] = {doc.id: (doc.to_dict() or {}) for doc in fs_docs}

    non_uid_keyed: List[Dict[str, Any]] = []
    fs_uid_to_doc_ids: Dict[str, List[str]] = defaultdict(list)

    for doc_id, data in fs_by_doc_id.items():
        fb_uid = (data.get("firebase_uid") or "").strip()
        effective_uid = fb_uid or doc_id
        fs_uid_to_doc_ids[effective_uid].append(doc_id)
        if fb_uid and doc_id != fb_uid:
            non_uid_keyed.append({
                "doc_id_masked": _mask_id(doc_id),
                "firebase_uid_masked": _mask_id(fb_uid),
                "role": _norm_role(data.get("role")),
                "is_active": _norm_bool(data.get("is_active")),
            })

    duplicate_firestore_uid_mappings: List[Dict[str, Any]] = []
    for uid, doc_ids in fs_uid_to_doc_ids.items():
        if len(doc_ids) > 1:
            duplicate_firestore_uid_mappings.append({
                "firebase_uid_masked": _mask_id(uid),
                "doc_ids_masked": [_mask_id(d) for d in sorted(doc_ids)],
                "count": len(doc_ids),
            })

    active_d1_missing_firebase_uid: List[Dict[str, Any]] = []
    duplicate_d1_firebase_uids: List[Dict[str, Any]] = []
    missing_canonical_firestore_docs: List[Dict[str, Any]] = []
    missing_inactive_firestore_docs: List[Dict[str, Any]] = []
    role_mismatches: List[Dict[str, Any]] = []
    active_status_mismatches: List[Dict[str, Any]] = []
    inactive_d1_active_firestore_access: List[Dict[str, Any]] = []

    total_d1_profiles = len(rows)
    active_d1_profiles = 0
    inactive_d1_profiles = 0
    matched_canonical_profiles = 0
    d1_uid_to_ids: Dict[str, List[str]] = defaultdict(list)

    for row_id, fb_uid, role, is_active in rows:
        uid = (fb_uid or "").strip()
        d1_active = bool(_norm_bool(is_active))
        d1_role = _norm_role(role)
        if d1_active:
            active_d1_profiles += 1
        else:
            inactive_d1_profiles += 1

        if not uid:
            if d1_active:
                active_d1_missing_firebase_uid.append({
                    "d1_id_masked": _mask_id(str(row_id)),
                    "role": d1_role,
                })
            continue

        d1_uid_to_ids[uid].append(str(row_id))

        if uid not in fs_by_doc_id:
            entry = {
                "d1_id_masked": _mask_id(str(row_id)),
                "firebase_uid_masked": _mask_id(uid),
                "role": d1_role,
                "d1_is_active": d1_active,
            }
            if d1_active:
                missing_canonical_firestore_docs.append(entry)
            else:
                missing_inactive_firestore_docs.append(entry)
            continue

        matched_canonical_profiles += 1
        fs_data = fs_by_doc_id[uid]
        fs_role = _norm_role(fs_data.get("role"))
        fs_active = _norm_bool(fs_data.get("is_active"))

        if d1_role != fs_role:
            role_mismatches.append({
                "d1_id_masked": _mask_id(str(row_id)),
                "firebase_uid_masked": _mask_id(uid),
                "d1_role": d1_role,
                "firestore_role": fs_role,
            })

        if fs_active is None or d1_active != fs_active:
            active_status_mismatches.append({
                "d1_id_masked": _mask_id(str(row_id)),
                "firebase_uid_masked": _mask_id(uid),
                "d1_is_active": d1_active,
                "firestore_is_active": fs_active,
            })

        if not d1_active and fs_active is True:
            inactive_d1_active_firestore_access.append({
                "d1_id_masked": _mask_id(str(row_id)),
                "firebase_uid_masked": _mask_id(uid),
                "role": d1_role,
            })

    for uid, ids in d1_uid_to_ids.items():
        if len(ids) > 1:
            duplicate_d1_firebase_uids.append({
                "firebase_uid_masked": _mask_id(uid),
                "d1_ids_masked": [_mask_id(i) for i in sorted(ids)],
                "count": len(ids),
            })

    errors = {
        "active_d1_missing_firebase_uid": active_d1_missing_firebase_uid,
        "duplicate_d1_firebase_uids": duplicate_d1_firebase_uids,
        "duplicate_firestore_uid_mappings": duplicate_firestore_uid_mappings,
        "missing_canonical_firestore_docs": missing_canonical_firestore_docs,
        "role_mismatches": role_mismatches,
        "active_status_mismatches": active_status_mismatches,
        "inactive_d1_active_firestore_access": inactive_d1_active_firestore_access,
    }
    warnings = {
        "missing_inactive_firestore_docs": missing_inactive_firestore_docs,
        "non_uid_keyed_firestore_docs": non_uid_keyed,
    }
    informational = {
        "total_firestore_profiles": len(fs_by_doc_id),
        "total_d1_profiles": total_d1_profiles,
        "active_d1_profiles": active_d1_profiles,
        "inactive_d1_profiles": inactive_d1_profiles,
        "matched_canonical_profiles": matched_canonical_profiles,
    }

    error_count = sum(len(v) for v in errors.values())
    warning_count = sum(len(v) for v in warnings.values())

    return {
        "summary": {
            "error_count": error_count,
            "warning_count": warning_count,
            "informational": informational,
        },
        "errors": errors,
        "warnings": warnings,
        "informational": informational,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Read-only Firestore/D1 profile compatibility audit")
    parser.add_argument("--sqlite-path", required=True, help="Required path to local read-only SQLite export of D1 profiles")
    parser.add_argument("--compact", action="store_true", help="Print compact single-line JSON instead of indented JSON")
    args = parser.parse_args()
    report = audit_profiles_readonly(args.sqlite_path)
    print(json.dumps(report, indent=None if args.compact else 2))
