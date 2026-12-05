# EI HUB TECH — Final Free-Tier Limits & Zero-Billing Review

**Operating Cost:** ₹0 / month (No paid plans, no credit card upgrades, no AI APIs)

---

| Service | Free Tier Plan | Verified Limits & Restrictions | Platform Guardrail |
|---|---|---|---|
| **Cloudflare D1** | Workers/D1 Free | 5M rows read/day, 100,000 rows written/day, 5 GB total storage, max 10 DBs | Probabilistic 1% nonce pruning + conservative ceiling of `≤ 20,000` signed `/api/*` req/day |
| **Vercel** | Hobby (Free) | Non-commercial Hobby limits, 100 GB bandwidth/mo, 4.5 MB Edge body limit, 2 crons/day (note: `*/5` cron in `vercel.json` requires Hobby-compatible schedule or external free trigger if restricted) | `middleware.ts` enforces 4.5 MB body cap (`413`) |
| **Render** | Free Web Service (`plan: free`) | 750 instance hours/mo, 512 MB RAM, sleeps after 15 min inactivity (30–50s cold start), ephemeral local disk | `render.yaml` set to `plan: free`; storage uploads capped at 2 MB; recommend HTTPS URLs for permanent logos |
| **Firebase** | Spark (Free) | 50,000 MAU (Auth), Firestore 50k reads / 20k writes / 1 GB | D1 is primary DB; Firestore used only for secondary profile sync |
| **Brevo** | Free | 300 transactional emails/day | Retries capped at 3 attempts with exponential backoff; `email_logs` tracks usage |

**Capacity Note:** The `≤ 20,000` signed `/api/*` requests/day ceiling is a conservative planning estimate assuming ~1–2 `edge_nonces` writes + ~1–3 domain writes per mutating request under D1 Free's 100,000 rows written/day limit. Never enable billing to bypass free-tier limits.
