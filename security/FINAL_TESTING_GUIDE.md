# EI HUB TECH — Final Testing Guide

---

## 1. Backend Test Suite (`pytest`)
Run the full isolated backend suite:
```powershell
python -m pytest backend/ -q --tb=short
```
Key security & multi-tenant suites:
- `backend/test_phase_a_r5_adversarial.py` — R5-01 multi-row INSERT & R5-02 INSERT SELECT adversarial suite.
- `backend/test_phase_a_r4_remediation.py` — R4-01..R4-04 SQL isolation tests.
- `backend/test_phase_a_multi_tenant.py` — Edge HMAC, key rotation, atomic nonce replay, migrations `005`–`007`.
- `backend/test_phase_a_reaudit_negative.py` — Cross-tenant IDOR, cron, import, and cache isolation.
- `backend/test_phase_b_multi_tenant_platform.py` — Super Admin, Tenant Admin, Website provisioning, Storage, Migration `008`.

## 2. Frontend Checks
```powershell
cd frontend
npm run lint
npm test
npm run build
```

## 3. Layerbase Remnants Scan
```powershell
Select-String -Path backend/app/*.py, backend/app/**/*.py, frontend/src/*.tsx, frontend/src/**/*.tsx, middleware.ts, vercel.json, render.yaml, wrangler.toml -Pattern 'layerbase' -CaseSensitive:$false
```
Expected result: `0` matches.
