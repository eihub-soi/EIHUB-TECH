"""
Multi-tenant foundation for EI HUB TECH (Phase A).
Provides:
- TenantContext & DEFAULT_TENANT_ID
- Edge HMAC-SHA256 tenant-host signature verification + key rotation + shared atomic nonce replay protection
- TenantScopedDB helper enforcing tenant_id isolation on tenant-owned queries
- D1ClientRegistry for future Hybrid per-tenant D1 routing
"""
from __future__ import annotations

import hashlib
import hmac
import os
import re
import secrets
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple

from fastapi import HTTPException

DEFAULT_TENANT_ID = "tenant_kgisl_eihub"
EDGE_REPLAY_WINDOW_SECONDS = 30


@dataclass(frozen=True)
class TenantContext:
    tenant_id: str
    slug: str
    status: str
    hostname: str
    d1_database_id: Optional[str] = None
    is_platform_admin: bool = False


def canonical_edge_payload(method: str, path: str, host: str, ts: int, nonce: str) -> bytes:
    clean_host = host.strip().lower().split(":")[0]
    return f"{method.upper()}|{path}|{clean_host}|{ts}|{nonce}".encode("utf-8")


def sign_edge_tenant_host(
    signing_key: str,
    method: str,
    path: str,
    host: str,
    ts: int,
    nonce: str,
) -> str:
    payload = canonical_edge_payload(method, path, host, ts, nonce)
    return hmac.new(signing_key.encode("utf-8"), payload, hashlib.sha256).hexdigest()


class AtomicNonceStore:
    """
    Shared atomic nonce replay protection backed by D1/SQLite `edge_nonces` table.
    Ensures replay resistance across multiple Render backend instances.
    """

    def __init__(self, db_execute_fn: Callable[[str, Optional[list]], Awaitable[Any]]):
        self._db_execute = db_execute_fn

    async def prune_expired(self, now_ts: Optional[int] = None) -> None:
        now = int(now_ts if now_ts is not None else time.time())
        try:
            await self._db_execute("DELETE FROM edge_nonces WHERE expires_at < ?", [now])
        except Exception:
            pass

    async def consume_nonce(self, nonce: str, host: str, now_ts: Optional[int] = None) -> bool:
        if not nonce or len(nonce) > 128:
            return False
        now = int(now_ts if now_ts is not None else time.time())
        expires_at = now + EDGE_REPLAY_WINDOW_SECONDS
        # Probabilistic prune (1% of requests) cuts D1 Free-tier write ops by ~50%
        # while preserving atomic INSERT OR IGNORE replay protection on every request.
        if secrets.randbelow(100) == 0:
            await self.prune_expired(now)
        res = await self._db_execute(
            "INSERT OR IGNORE INTO edge_nonces (nonce, host, expires_at) VALUES (?, ?, ?)",
            [nonce, host.strip().lower().split(":")[0], expires_at],
        )
        return bool(res and getattr(res, "changes", 0) == 1)


async def verify_edge_tenant_signature(
    *,
    method: str,
    path: str,
    headers: Dict[str, str],
    nonce_store: Optional[AtomicNonceStore] = None,
    now_ts: Optional[int] = None,
    enforce_production: Optional[bool] = None,
) -> Optional[str]:
    """
    Verify signed Vercel-to-Render tenant-host assertion.
    Rejects spoofed X-Tenant-ID / X-Tenant-Slug headers unconditionally.
    When EDGE_TENANT_SIGNING_KEY is configured (or in production runtime), fails closed
    on missing, invalid, expired, or replayed signatures.
    Returns verified lowercase hostname if edge-signed, or None in local/unconfigured dev mode.
    """
    import sys

    lower_headers = {k.lower(): v for k, v in headers.items()}

    # Never trust client-supplied tenant ID or slug override headers
    if "x-tenant-id" in lower_headers or "x-tenant-slug" in lower_headers:
        raise HTTPException(status_code=403, detail="Client-supplied tenant headers are not permitted.")

    primary_key = (os.environ.get("EDGE_TENANT_SIGNING_KEY") or "").strip()
    prev_key = (os.environ.get("EDGE_TENANT_SIGNING_KEY_PREV") or "").strip()
    is_prod_env = (
        os.environ.get("ENV", "").strip().lower() == "production"
        or os.environ.get("ENVIRONMENT", "").strip().lower() == "production"
    )
    is_test_runtime = (
        os.environ.get("TESTING") == "True"
        or "pytest" in sys.modules
        or "unittest" in sys.modules
    )
    must_enforce = (
        enforce_production
        if enforce_production is not None
        else (os.environ.get("EDGE_REQUIRE_SIGNATURE", "").lower() == "true" or (is_prod_env and not is_test_runtime))
    )
    if not primary_key and not prev_key:
        if must_enforce:
            raise HTTPException(status_code=503, detail="Edge tenant signing key not configured in production.")
        # Local development / test mode without edge signing key configured
        if "x-forwarded-host" in lower_headers and is_prod_env:
            raise HTTPException(status_code=403, detail="Unsigned forwarded host rejected.")
        return None

    host = (lower_headers.get("x-tenant-host") or "").strip().lower().split(":")[0]
    ts_raw = (lower_headers.get("x-tenant-host-ts") or "").strip()
    nonce = (lower_headers.get("x-tenant-host-nonce") or "").strip()
    sig = (lower_headers.get("x-tenant-host-sig") or "").strip().lower()

    if not host or not ts_raw or not nonce or not sig:
        raise HTTPException(status_code=403, detail="Missing signed tenant-host assertion.")

    try:
        ts = int(ts_raw)
    except ValueError:
        raise HTTPException(status_code=403, detail="Invalid tenant-host timestamp.")

    now = int(now_ts if now_ts is not None else time.time())
    if abs(now - ts) > EDGE_REPLAY_WINDOW_SECONDS:
        raise HTTPException(status_code=403, detail="Expired tenant-host signature.")

    matched = False
    for key in (primary_key, prev_key):
        if not key:
            continue
        expected = sign_edge_tenant_host(key, method, path, host, ts, nonce)
        if hmac.compare_digest(expected, sig):
            matched = True
            break

    if not matched:
        raise HTTPException(status_code=403, detail="Invalid tenant-host signature.")

    if nonce_store is None:
        raise HTTPException(status_code=503, detail="Shared nonce store unavailable.")

    consumed = await nonce_store.consume_nonce(nonce, host, now_ts=now)
    if not consumed:
        raise HTTPException(status_code=403, detail="Replayed tenant-host nonce.")

    return host


_SQL_TOKEN_RE = re.compile(
    r"""
    /\*.*?\*/                # block comment
    |--[^\r\n]*              # line comment
    |'(?:''|[^'])*'          # single-quoted string
    |"(?:""|[^"])*"          # double-quoted identifier
    |[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)*  # identifier / dotted col
    |[0-9]+(?:\.[0-9]+)?     # number
    |!=|<>|<=|>=|[=<>(),;?*+-] # operators/punct
    """,
    re.IGNORECASE | re.VERBOSE | re.DOTALL,
)


def _tokenize_sql(sql: str) -> Tuple[List[str], List[Optional[int]]]:
    tokens: List[str] = []
    param_idxs: List[Optional[int]] = []
    q_idx = 0
    for m in _SQL_TOKEN_RE.finditer(sql):
        tok = m.group(0)
        if tok.startswith("--") or tok.startswith("/*"):
            continue
        if tok.startswith("'"):
            tokens.append("__STR__")
            param_idxs.append(None)
        elif tok.startswith('"'):
            tokens.append(tok[1:-1].lower())
            param_idxs.append(None)
        else:
            low = tok.lower()
            tokens.append(low)
            if low == "?":
                param_idxs.append(q_idx)
                q_idx += 1
            else:
                param_idxs.append(None)
    return tokens, param_idxs


def _find_matching_paren(tokens: List[str], open_idx: int) -> int:
    depth = 0
    for i in range(open_idx, len(tokens)):
        if tokens[i] == "(":
            depth += 1
        elif tokens[i] == ")":
            depth -= 1
            if depth == 0:
                return i
    raise RuntimeError("Security invariant violation: unbalanced SQL parentheses.")


def _split_top_level(
    tokens: List[str], param_idxs: List[Optional[int]], sep: str
) -> List[Tuple[List[str], List[Optional[int]]]]:
    parts: List[Tuple[List[str], List[Optional[int]]]] = []
    cur_t: List[str] = []
    cur_p: List[Optional[int]] = []
    depth = 0
    for tok, pidx in zip(tokens, param_idxs):
        if tok == "(":
            depth += 1
        elif tok == ")":
            depth -= 1
        if depth == 0 and tok == sep:
            parts.append((cur_t, cur_p))
            cur_t = []
            cur_p = []
        else:
            cur_t.append(tok)
            cur_p.append(pidx)
    parts.append((cur_t, cur_p))
    return parts


def _is_tenant_predicate_leaf(
    tokens: List[str],
    param_idxs: List[Optional[int]],
    required_param_idxs: List[int],
    expected_alias: Optional[str] = None,
) -> bool:
    """
    Strictly validate a bare atomic tenant_id predicate:
      [alias.]tenant_id = ?
      [alias.]tenant_id = other_alias.tenant_id
      [alias.]tenant_id IN (?, ...)
    Rejects NOT, IS FALSE, CASE, COALESCE, IFNULL, string literals, and tautologies.
    """
    if not tokens:
        return False
    lhs = tokens[0]
    if lhs != "tenant_id" and not lhs.endswith(".tenant_id"):
        return False
    if expected_alias:
        if lhs != f"{expected_alias}.tenant_id" and lhs != "tenant_id":
            return False

    if len(tokens) == 3 and tokens[1] == "=":
        rhs = tokens[2]
        if rhs == "?":
            if param_idxs[2] is not None:
                required_param_idxs.append(param_idxs[2])
            return True
        if rhs.endswith(".tenant_id") and rhs != lhs:
            return True
        return False

    if len(tokens) >= 5 and tokens[1] == "in" and tokens[2] == "(" and tokens[-1] == ")":
        inner_t = tokens[3:-1]
        inner_p = param_idxs[3:-1]
        if not inner_t:
            return False
        for idx, (t, p) in enumerate(zip(inner_t, inner_p)):
            if idx % 2 == 0:
                if t != "?" or p is None:
                    return False
                required_param_idxs.append(p)
            else:
                if t != ",":
                    return False
        return len(inner_t) % 2 == 1

    return False


def _expr_is_tenant_scoped(
    tokens: List[str],
    param_idxs: List[Optional[int]],
    required_param_idxs: List[int],
    expected_alias: Optional[str] = None,
) -> bool:
    """
    Boolean expression tree evaluator for WHERE / ON clauses:
    - Rejects unary NOT / postfix IS FALSE / IS NOT TRUE.
    - OR(A, B) is scoped ONLY if BOTH A and B are scoped.
    - AND(A, B) is scoped if A is scoped OR B is scoped.
    - Parenthesized group (E) delegates recursively to E.
    """
    if not tokens:
        return False
    while len(tokens) >= 2 and tokens[0] == "(" and _find_matching_paren(tokens, 0) == len(tokens) - 1:
        tokens = tokens[1:-1]
        param_idxs = param_idxs[1:-1]
    if not tokens:
        return False
    if tokens[0] == "not":
        return False

    or_branches = _split_top_level(tokens, param_idxs, "or")
    if len(or_branches) > 1:
        return all(
            _expr_is_tenant_scoped(bt, bp, required_param_idxs, expected_alias=expected_alias)
            for bt, bp in or_branches
        )

    and_branches = _split_top_level(tokens, param_idxs, "and")
    if len(and_branches) > 1:
        return any(
            _expr_is_tenant_scoped(bt, bp, required_param_idxs, expected_alias=expected_alias)
            for bt, bp in and_branches
        )

    return _is_tenant_predicate_leaf(tokens, param_idxs, required_param_idxs, expected_alias=expected_alias)


def _extract_clause_tokens(
    tokens: List[str], param_idxs: List[Optional[int]], start_kw: str, stop_kws: set
) -> Tuple[List[str], List[Optional[int]]]:
    depth = 0
    start_idx = -1
    for i, tok in enumerate(tokens):
        if tok == "(":
            depth += 1
        elif tok == ")":
            depth -= 1
        elif depth == 0 and tok == start_kw:
            start_idx = i + 1
            break
    if start_idx == -1:
        return [], []
    out_t: List[str] = []
    out_p: List[Optional[int]] = []
    depth = 0
    for i in range(start_idx, len(tokens)):
        tok = tokens[i]
        if tok == "(":
            depth += 1
        elif tok == ")":
            depth -= 1
        elif depth == 0 and tok in stop_kws:
            break
        out_t.append(tok)
        out_p.append(param_idxs[i])
    return out_t, out_p


def _validate_nested_subqueries(
    tokens: List[str],
    param_idxs: List[Optional[int]],
    cte_names: set,
    required_param_idxs: List[int],
) -> None:
    i = 0
    while i < len(tokens):
        if tokens[i] == "(" and i + 1 < len(tokens) and tokens[i + 1] in ("select", "with"):
            end_idx = _find_matching_paren(tokens, i)
            _validate_statement_tokens(
                tokens[i + 1 : end_idx],
                param_idxs[i + 1 : end_idx],
                cte_names,
                required_param_idxs,
            )
            i = end_idx + 1
        else:
            i += 1


def _parse_from_tables(
    from_tokens: List[str], from_pidxs: List[Optional[int]]
) -> Tuple[Tuple[str, Optional[str]], List[Tuple[str, Optional[str], List[str], List[Optional[int]]]]]:
    """
    Parse primary FROM table and explicit JOINs with their ON clauses.
    Rejects comma-joins (',' at depth 0).
    """
    depth = 0
    for tok in from_tokens:
        if tok == "(":
            depth += 1
        elif tok == ")":
            depth -= 1
        elif depth == 0 and tok == ",":
            raise RuntimeError("Security invariant violation: comma-joins are not permitted; use explicit JOIN ... ON.")

    join_kws = {"join", "left", "right", "inner", "cross", "full", "outer"}
    # Primary table
    idx = 0
    if from_tokens[0] == "(":
        end_p = _find_matching_paren(from_tokens, 0)
        primary_name = "__subquery__"
        idx = end_p + 1
    else:
        primary_name = from_tokens[0]
        idx = 1

    primary_alias: Optional[str] = None
    if idx < len(from_tokens) and from_tokens[idx] == "as" and idx + 1 < len(from_tokens):
        primary_alias = from_tokens[idx + 1]
        idx += 2
    elif idx < len(from_tokens) and from_tokens[idx] not in join_kws:
        primary_alias = from_tokens[idx]
        idx += 1

    joins: List[Tuple[str, Optional[str], List[str], List[Optional[int]]]] = []
    while idx < len(from_tokens):
        while idx < len(from_tokens) and from_tokens[idx] in join_kws:
            idx += 1
        if idx >= len(from_tokens):
            break
        if from_tokens[idx] == "(":
            end_p = _find_matching_paren(from_tokens, idx)
            j_name = "__subquery__"
            idx = end_p + 1
        else:
            j_name = from_tokens[idx]
            idx += 1
        j_alias: Optional[str] = None
        if idx < len(from_tokens) and from_tokens[idx] == "as" and idx + 1 < len(from_tokens):
            j_alias = from_tokens[idx + 1]
            idx += 2
        elif idx < len(from_tokens) and from_tokens[idx] not in (join_kws | {"on"}):
            j_alias = from_tokens[idx]
            idx += 1
        on_t: List[str] = []
        on_p: List[Optional[int]] = []
        if idx < len(from_tokens) and from_tokens[idx] == "on":
            idx += 1
            d = 0
            while idx < len(from_tokens):
                t = from_tokens[idx]
                if t == "(":
                    d += 1
                elif t == ")":
                    d -= 1
                elif d == 0 and t in join_kws:
                    break
                on_t.append(t)
                on_p.append(from_pidxs[idx])
                idx += 1
        joins.append((j_name, j_alias, on_t, on_p))

    return (primary_name, primary_alias), joins


def _validate_select_branch(
    tokens: List[str],
    param_idxs: List[Optional[int]],
    cte_names: set,
    required_param_idxs: List[int],
) -> None:
    _validate_nested_subqueries(tokens, param_idxs, cte_names, required_param_idxs)
    stop_kws = {"where", "group", "having", "order", "limit", "union", "intersect", "except", "returning"}
    from_t, from_p = _extract_clause_tokens(tokens, param_idxs, "from", stop_kws)
    if not from_t:
        return
    (primary_name, primary_alias), joins = _parse_from_tables(from_t, from_p)
    where_t, where_p = _extract_clause_tokens(tokens, param_idxs, "where", stop_kws)

    if primary_name not in cte_names and primary_name != "__subquery__":
        expected_a = primary_alias if joins else (primary_alias or None)
        if not _expr_is_tenant_scoped(where_t, where_p, required_param_idxs, expected_alias=expected_a):
            raise RuntimeError("Security invariant violation: primary FROM table must enforce tenant_id in WHERE.")

    for j_name, j_alias, on_t, on_p in joins:
        if j_name in cte_names or j_name == "__subquery__":
            continue
        j_ident = j_alias or j_name
        scoped_in_on = _expr_is_tenant_scoped(on_t, on_p, required_param_idxs, expected_alias=j_ident)
        scoped_in_where = _expr_is_tenant_scoped(where_t, where_p, required_param_idxs, expected_alias=j_ident)
        if not (scoped_in_on or scoped_in_where):
            raise RuntimeError(f"Security invariant violation: joined table '{j_name}' must enforce tenant_id in ON or WHERE.")


def _unwrap_with_ctes(
    tokens: List[str],
    param_idxs: List[Optional[int]],
    inherited_ctes: Optional[set] = None,
) -> Tuple[List[str], List[Optional[int]], set]:
    cte_names = set(inherited_ctes or ())
    if not tokens or tokens[0] != "with":
        return tokens, param_idxs, cte_names
    idx = 1
    if idx < len(tokens) and tokens[idx] == "recursive":
        idx += 1
    while idx < len(tokens):
        if idx >= len(tokens):
            raise RuntimeError("Security invariant violation: malformed WITH CTE.")
        cte_name = tokens[idx]
        idx += 1
        if idx < len(tokens) and tokens[idx] == "(":
            idx = _find_matching_paren(tokens, idx) + 1
        if idx >= len(tokens) or tokens[idx] != "as" or idx + 1 >= len(tokens) or tokens[idx + 1] != "(":
            raise RuntimeError("Security invariant violation: malformed WITH CTE.")
        end_p = _find_matching_paren(tokens, idx + 1)
        cte_names.add(cte_name)
        idx = end_p + 1
        if idx < len(tokens) and tokens[idx] == ",":
            idx += 1
        else:
            break
    return tokens[idx:], param_idxs[idx:], cte_names


def _split_select_set_branches(
    tokens: List[str], param_idxs: List[Optional[int]]
) -> List[Tuple[List[str], List[Optional[int]]]]:
    depth = 0
    branch_start = 0
    branches: List[Tuple[List[str], List[Optional[int]]]] = []
    i = 0
    while i < len(tokens):
        tok = tokens[i]
        if tok == "(":
            depth += 1
        elif tok == ")":
            depth -= 1
        elif depth == 0 and tok in ("union", "intersect", "except"):
            branches.append((tokens[branch_start:i], param_idxs[branch_start:i]))
            if i + 1 < len(tokens) and tokens[i + 1] == "all":
                i += 1
            branch_start = i + 1
        i += 1
    branches.append((tokens[branch_start:], param_idxs[branch_start:]))
    return branches


def _validate_insert_select_projections(
    select_tokens: List[str],
    select_pidxs: List[Optional[int]],
    cols: List[str],
    tid_col_pos: int,
    cte_names: set,
    req_p: List[int],
) -> None:
    """
    Validate every SELECT branch of an INSERT ... SELECT / INSERT ... WITH ... SELECT
    to ensure the projection at `tid_col_pos` strictly binds `self.tenant_id` via `?`
    or references `[alias.]tenant_id` from a validated non-outer-joined base table.
    """
    body_t, body_p, local_ctes = _unwrap_with_ctes(select_tokens, select_pidxs, cte_names)
    if not body_t or body_t[0] != "select":
        raise RuntimeError("Security invariant violation: INSERT SELECT must resolve to a SELECT statement.")

    branches = _split_select_set_branches(body_t, body_p)
    stop_kws = {"where", "group", "having", "order", "limit", "union", "intersect", "except", "returning"}
    outer_join_kws = {"left", "right", "full", "outer", "cross"}

    for bt, bp in branches:
        if not bt or bt[0] != "select":
            raise RuntimeError("Security invariant violation: malformed SELECT branch in INSERT SELECT.")
        proj_start = 1
        if proj_start < len(bt) and bt[proj_start] in ("distinct", "all"):
            proj_start += 1

        depth = 0
        from_idx = -1
        end_proj_idx = len(bt)
        for i in range(proj_start, len(bt)):
            t = bt[i]
            if t == "(":
                depth += 1
            elif t == ")":
                depth -= 1
            elif depth == 0:
                if t == "from":
                    from_idx = i
                    end_proj_idx = i
                    break
                if t in stop_kws:
                    end_proj_idx = i
                    break

        proj_t = bt[proj_start:end_proj_idx]
        proj_p = bp[proj_start:end_proj_idx]
        if not proj_t:
            raise RuntimeError("Security invariant violation: empty SELECT projection in INSERT SELECT.")

        proj_items = _split_top_level(proj_t, proj_p, ",")
        for pt, _ in proj_items:
            if not pt or any(tok == "*" or tok.endswith(".*") for tok in pt):
                raise RuntimeError("Security invariant violation: wildcard or empty projection not permitted in INSERT SELECT.")
        if len(proj_items) != len(cols):
            raise RuntimeError("Security invariant violation: INSERT SELECT projection count must match target column list.")

        pt, pp = proj_items[tid_col_pos]
        if len(pt) >= 3 and pt[-2] == "as":
            expr_t, expr_p = pt[:-2], pp[:-2]
        elif len(pt) == 2 and pt[0] in ("?", "tenant_id") or (len(pt) == 2 and pt[0].endswith(".tenant_id")):
            expr_t, expr_p = pt[:-1], pp[:-1]
        else:
            expr_t, expr_p = pt, pp

        if expr_t == ["?"] and expr_p[0] is not None:
            req_p.append(expr_p[0])
            continue

        if len(expr_t) == 1 and (expr_t[0] == "tenant_id" or expr_t[0].endswith(".tenant_id")):
            if from_idx == -1:
                raise RuntimeError("Security invariant violation: INSERT SELECT tenant_id column requires a FROM table.")
            from_t, from_p = _extract_clause_tokens(bt, bp, "from", stop_kws)
            (primary_name, primary_alias), joins = _parse_from_tables(from_t, from_p)

            # Determine which joined tables are inner joins (cannot produce NULL tenant_id)
            allowed_idents = set()
            if primary_name not in local_ctes and primary_name != "__subquery__":
                allowed_idents.add(primary_alias or primary_name)
                if not joins:
                    allowed_idents.add("tenant_id")

            # Scan from_t to check join types for each join
            if joins:
                # Re-walk join keywords in from_t at depth 0 to classify outer vs inner joins
                d = 0
                cur_join_is_outer = False
                join_idx = 0
                idx = 0
                join_kws = {"join", "left", "right", "inner", "cross", "full", "outer"}
                # Skip primary table
                if from_t[0] == "(":
                    idx = _find_matching_paren(from_t, 0) + 1
                else:
                    idx = 1
                if idx < len(from_t) and from_t[idx] == "as" and idx + 1 < len(from_t):
                    idx += 2
                elif idx < len(from_t) and from_t[idx] not in join_kws:
                    idx += 1
                while idx < len(from_t) and join_idx < len(joins):
                    cur_join_is_outer = False
                    while idx < len(from_t) and from_t[idx] in join_kws:
                        if from_t[idx] in outer_join_kws:
                            cur_join_is_outer = True
                        idx += 1
                    if idx >= len(from_t):
                        break
                    j_name, j_alias, _, _ = joins[join_idx]
                    join_idx += 1
                    if not cur_join_is_outer and j_name not in local_ctes and j_name != "__subquery__":
                        allowed_idents.add(j_alias or j_name)
                    if from_t[idx] == "(":
                        idx = _find_matching_paren(from_t, idx) + 1
                    else:
                        idx += 1
                    if idx < len(from_t) and from_t[idx] == "as" and idx + 1 < len(from_t):
                        idx += 2
                    elif idx < len(from_t) and from_t[idx] not in (join_kws | {"on"}):
                        idx += 1
                    if idx < len(from_t) and from_t[idx] == "on":
                        idx += 1
                        d = 0
                        while idx < len(from_t):
                            tok = from_t[idx]
                            if tok == "(":
                                d += 1
                            elif tok == ")":
                                d -= 1
                            elif d == 0 and tok in join_kws:
                                break
                            idx += 1

            ref = expr_t[0]
            if ref == "tenant_id":
                if "tenant_id" not in allowed_idents:
                    raise RuntimeError("Security invariant violation: unqualified tenant_id in INSERT SELECT requires single non-CTE base table.")
            else:
                alias_part = ref[: -len(".tenant_id")]
                if alias_part not in allowed_idents:
                    raise RuntimeError("Security invariant violation: INSERT SELECT tenant_id projection must come from a validated non-outer-joined base table.")
            continue

        raise RuntimeError(
            "Security invariant violation: INSERT SELECT tenant_id projection must bind ? or a validated tenant-scoped table's tenant_id."
        )


def _validate_statement_tokens(
    tokens: List[str],
    param_idxs: List[Optional[int]],
    inherited_ctes: Optional[set] = None,
    required_param_idxs: Optional[List[int]] = None,
) -> List[int]:
    if not tokens:
        raise RuntimeError("Security invariant violation: empty SQL statement.")
    cte_names = set(inherited_ctes or ())
    req_p = required_param_idxs if required_param_idxs is not None else []

    if tokens[0] == "with":
        idx = 1
        if idx < len(tokens) and tokens[idx] == "recursive":
            idx += 1
        while idx < len(tokens):
            if idx >= len(tokens):
                raise RuntimeError("Security invariant violation: malformed WITH CTE.")
            cte_name = tokens[idx]
            idx += 1
            if idx < len(tokens) and tokens[idx] == "(":
                idx = _find_matching_paren(tokens, idx) + 1
            if idx >= len(tokens) or tokens[idx] != "as" or idx + 1 >= len(tokens) or tokens[idx + 1] != "(":
                raise RuntimeError("Security invariant violation: malformed WITH CTE.")
            end_p = _find_matching_paren(tokens, idx + 1)
            _validate_statement_tokens(tokens[idx + 2 : end_p], param_idxs[idx + 2 : end_p], cte_names, req_p)
            cte_names.add(cte_name)
            idx = end_p + 1
            if idx < len(tokens) and tokens[idx] == ",":
                idx += 1
            else:
                break
        tokens = tokens[idx:]
        param_idxs = param_idxs[idx:]
        if not tokens:
            raise RuntimeError("Security invariant violation: WITH CTE missing main statement.")

    head = tokens[0]
    if head == "select":
        branches = _split_select_set_branches(tokens, param_idxs)
        for bt, bp in branches:
            _validate_select_branch(bt, bp, cte_names, req_p)
        return req_p

    if head == "insert":
        _validate_nested_subqueries(tokens, param_idxs, cte_names, req_p)
        if len(tokens) >= 4 and tokens[1] == "into":
            into_idx = 1
        elif len(tokens) >= 6 and tokens[1:4] == ["or", "ignore", "into"]:
            into_idx = 3
        else:
            raise RuntimeError(
                "Security invariant violation: only INSERT INTO or INSERT OR IGNORE INTO is permitted in TenantScopedDB."
            )
        col_open = into_idx + 2
        if col_open >= len(tokens) or tokens[col_open] != "(":
            raise RuntimeError("Security invariant violation: INSERT must specify explicit column list with tenant_id.")
        col_close = _find_matching_paren(tokens, col_open)
        raw_col_tokens = tokens[col_open + 1 : col_close]
        col_items = _split_top_level(raw_col_tokens, param_idxs[col_open + 1 : col_close], ",")
        cols: List[str] = []
        for ct, _ in col_items:
            if len(ct) != 1 or not re.fullmatch(r"[a-z_][a-z0-9_]*", ct[0]):
                raise RuntimeError("Security invariant violation: malformed column name in INSERT column list.")
            cols.append(ct[0])
        if cols.count("tenant_id") != 1:
            raise RuntimeError("Security invariant violation: INSERT must include tenant_id column exactly once.")
        tid_col_pos = cols.index("tenant_id")
        rest_t = tokens[col_close + 1 :]
        rest_p = param_idxs[col_close + 1 :]
        if rest_t and rest_t[0] == "values":
            pos = 1
            tuple_count = 0
            while pos < len(rest_t):
                if rest_t[pos] != "(":
                    raise RuntimeError("Security invariant violation: malformed INSERT VALUES tuple.")
                val_close = _find_matching_paren(rest_t, pos)
                val_items = _split_top_level(rest_t[pos + 1 : val_close], rest_p[pos + 1 : val_close], ",")
                if len(val_items) != len(cols):
                    raise RuntimeError("Security invariant violation: INSERT VALUES tuple column count mismatch.")
                vt, vp = val_items[tid_col_pos]
                if vt != ["?"] or vp[0] is None:
                    raise RuntimeError("Security invariant violation: INSERT tenant_id must use a bound ? parameter in every tuple.")
                req_p.append(vp[0])
                tuple_count += 1
                pos = val_close + 1
                if pos < len(rest_t) and rest_t[pos] == ",":
                    pos += 1
                    if pos >= len(rest_t):
                        raise RuntimeError("Security invariant violation: trailing comma in INSERT VALUES.")
                    continue
                break
            if tuple_count == 0:
                raise RuntimeError("Security invariant violation: INSERT VALUES must contain at least one tuple.")
            if pos < len(rest_t):
                trailing = rest_t[pos:]
                if trailing[0] == "returning" and len(trailing) >= 2 and "?" not in trailing and "select" not in trailing:
                    pass
                else:
                    raise RuntimeError("Security invariant violation: unsupported trailing clause in INSERT VALUES.")
        elif rest_t and rest_t[0] in ("select", "with"):
            _validate_statement_tokens(rest_t, rest_p, cte_names, req_p)
            _validate_insert_select_projections(rest_t, rest_p, cols, tid_col_pos, cte_names, req_p)
        else:
            raise RuntimeError("Security invariant violation: unsupported INSERT structure.")
        return req_p

    if head in ("update", "delete"):
        _validate_nested_subqueries(tokens, param_idxs, cte_names, req_p)
        if head == "update":
            set_idx = tokens.index("set") if "set" in tokens else -1
            where_idx = tokens.index("where") if "where" in tokens else len(tokens)
            if set_idx != -1 and "from" in tokens[set_idx:where_idx]:
                raise RuntimeError("Security invariant violation: UPDATE ... FROM is not permitted in TenantScopedDB.")
        where_t, where_p = _extract_clause_tokens(tokens, param_idxs, "where", {"returning", "order", "limit"})
        if not _expr_is_tenant_scoped(where_t, where_p, req_p):
            raise RuntimeError(f"Security invariant violation: {head.upper()} must enforce tenant_id in WHERE.")
        return req_p

    raise RuntimeError(f"Security invariant violation: unsupported SQL statement '{head}'.")


class TenantScopedDB:
    """
    Mandatory tenant-scoped database helper preventing unscoped cross-tenant queries.
    """

    def __init__(
        self,
        tenant_id: str,
        db_query_fn: Callable[[str, Optional[list]], Awaitable[List[Dict[str, Any]]]],
        db_execute_fn: Callable[[str, Optional[list]], Awaitable[Any]],
    ):
        if not tenant_id or not isinstance(tenant_id, str):
            raise ValueError("TenantScopedDB requires a valid non-empty tenant_id.")
        self.tenant_id = tenant_id
        self._db_query = db_query_fn
        self._db_execute = db_execute_fn

    def _assert_scoped(self, sql: str, params: Optional[list] = None, validate_params: bool = False) -> None:
        tokens, param_idxs = _tokenize_sql(sql)
        if tokens and tokens[-1] == ";":
            tokens = tokens[:-1]
            param_idxs = param_idxs[:-1]
        if ";" in tokens:
            raise RuntimeError("Security invariant violation: multiple SQL statements are not permitted.")
        req_param_idxs = _validate_statement_tokens(tokens, param_idxs)

        if validate_params:
            params_list = list(params) if params is not None else []
            expected_count = sum(1 for t in tokens if t == "?")
            if len(params_list) != expected_count:
                raise RuntimeError(
                    f"Security invariant violation: SQL parameter count mismatch (expected {expected_count}, got {len(params_list)})."
                )
            for idx in req_param_idxs:
                if params_list[idx] != self.tenant_id:
                    raise RuntimeError(
                        "Security invariant violation: bound tenant_id parameter does not match active tenant."
                    )

    async def query(self, sql: str, params: Optional[list] = None) -> List[Dict[str, Any]]:
        params_list = list(params) if params is not None else []
        self._assert_scoped(sql, params_list, validate_params=True)
        return await self._db_query(sql, params_list)

    async def execute(self, sql: str, params: Optional[list] = None) -> Any:
        params_list = list(params) if params is not None else []
        self._assert_scoped(sql, params_list, validate_params=True)
        return await self._db_execute(sql, params_list)

    def assert_statements(self, statements: List[Any]) -> List[Any]:
        for stmt in statements:
            sql_str = getattr(stmt, "sql", None) or str(stmt)
            if sql_str.strip().upper().startswith("SELECT 1"):
                continue
            stmt_args = getattr(stmt, "args", None)
            self._assert_scoped(sql_str, stmt_args, validate_params=(stmt_args is not None))
        return statements

    async def get_by_id(self, table: str, row_id: str, id_col: str = "id") -> Optional[Dict[str, Any]]:
        rows = await self.query(
            f"SELECT * FROM {table} WHERE {id_col} = ? AND tenant_id = ? LIMIT 1",
            [row_id, self.tenant_id],
        )
        return rows[0] if rows else None

    async def delete_by_id(self, table: str, row_id: str, id_col: str = "id") -> Any:
        return await self.execute(
            f"DELETE FROM {table} WHERE {id_col} = ? AND tenant_id = ?",
            [row_id, self.tenant_id],
        )


class D1ClientRegistry:
    """
    Server-side D1 client registry for Hybrid multi-DB architecture.
    Resolves database_id strictly from server-side TenantContext (never from client input).
    """

    def __init__(
        self,
        default_database_id: str,
        client_factory: Callable[[str], Any],
        max_cached: int = 32,
    ):
        self.default_database_id = default_database_id
        self._factory = client_factory
        self._max_cached = max(1, max_cached)
        self._clients: OrderedDict[str, Any] = OrderedDict()

    def get_client_for_tenant(self, tenant_ctx: TenantContext) -> Any:
        db_id = (tenant_ctx.d1_database_id or self.default_database_id or "").strip()
        if not db_id:
            raise RuntimeError("No target D1 database_id configured for tenant.")
        if db_id in self._clients:
            self._clients.move_to_end(db_id)
            return self._clients[db_id]
        client = self._factory(db_id)
        self._clients[db_id] = client
        while len(self._clients) > self._max_cached:
            self._clients.popitem(last=False)
        return client
