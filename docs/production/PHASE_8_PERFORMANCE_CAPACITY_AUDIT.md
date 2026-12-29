# EI HUB TECH — Phase 8: Performance and Capacity Audit

**Baseline Release:** `eababd0` (`main`)  
**Benchmark Script:** `scripts/load/local_concurrency_bench.mjs` (preserved unmodified)

---

## 1. Safe Local Concurrency Benchmark Results

Executed `node scripts/load/local_concurrency_bench.mjs` against Worker `fetch()` + in-memory SQLite (`100` distinct users, signed HMAC + RS256 JWTs, zero Production traffic):

| Concurrent Requests | Distinct Users | `200 OK` | `429` | Infra Error % | RPS | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Firebase Lookups | Heap (MB) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `100` | `100` | `100` | `0` | `0%` | `778` | `76.72` | `71.12` | `97.47` | `99.56` | `100` (cold) | `22.9` |
| `500` | `100` | `500` | `0` | `0%` | `1007` | `270.56` | `223.13` | `439.15` | `452.09` | `0` (cached) | `54.9` |
| `1000` | `100` | `1000` | `0` | `0%` | `1035` | `680.55` | `671.22` | `856.85` | `870.73` | `0` (cached) | `50.4` |

---

## 2. Frontend Production Bundle Audit (`npm --prefix frontend run build`)

- `vite v5.4.21` (`3091` modules, `16.55s`, `PWA v1.3.0` precaching `81` entries / `7698.44 KiB`).
- Largest chunks:
  - `vendor-core`: `729.57 kB` (gzip `241.02 kB`)
  - `vendor-pdf`: `608.91 kB` (gzip `182.67 kB`)
  - `vendor-pdfjs`: `500.10 kB` (gzip `149.76 kB`)
  - `vendor-firebase`: `393.88 kB` (gzip `93.15 kB`)
  - `vendor-charts`: `341.84 kB` (gzip `85.18 kB`)
  - `index`: `299.71 kB` (gzip `120.73 kB`)
  - `ImportManager`: `278.22 kB` (gzip `71.45 kB`)

---

## 3. Identified Bottlenecks & Realistic Capacity Conclusions

1. **D1 `edge_nonces` Write per Signed Request (`workers/track-a/src/db.ts`):** Even on `GET` requests, cross-isolate replay protection performs an `INSERT INTO edge_nonces` write to the single-primary D1 database (`ei-hub-soi`). Local `:memory:` SQLite hides network RTT and D1 primary write serialization.
2. **Firebase Revocation Lookup (`workers/track-a/src/auth.ts`):** Cold-cache requests perform 1 external Identity Toolkit lookup (`100` lookups for `100` cold users), then hit the bounded 60-second SHA-256 token cache (`0` lookups at `500` and `1000` requests).
3. **Frontend Chunk Size:** `vendor-core`, `vendor-pdf`, and `vendor-pdfjs` exceed 500 kB minified; lazy-loading works for route pages (`AdminDashboard`, `ImportManager`), while `vendor-core` (`729.57 kB`) is still loaded upfront.
4. **Realistic Capacity Verdict:** **100,000 concurrent active users is NOT supported** on the current single-D1-primary `edge_nonces` write path, and is not claimed. The current architecture is well-suited for institutional college workloads (hundreds to low thousands of active users), while scaling to 100K concurrent users would require moving cross-isolate nonce replay state off D1 (e.g., sharded Durable Objects) with separate approval.
