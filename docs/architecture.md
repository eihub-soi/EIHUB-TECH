# Codebase Architecture

## Overview
EI HUB is a single-institution laboratory inventory and operations application built with a **React + TypeScript + Vite PWA** frontend, **Vercel Edge Middleware** HMAC API proxy, and a **Cloudflare Workers (TypeScript)** backend backed by **Cloudflare D1 (SQLite)** and **Cloudflare KV**.

## Directory Structure

```text
/project-root
├── frontend/                  # React + Vite + Tailwind + PWA application
│   ├── src/
│   │   ├── components/        # Reusable UI, modals, navigation, and import components
│   │   ├── contexts/          # AuthContext, CartContext
│   │   ├── hooks/             # useD1SyncState, useRealtimeSubscription, usePagination, etc.
│   │   ├── layouts/           # AppLayout
│   │   ├── lib/               # d1_client.ts (/api/auth/me session helper)
│   │   ├── pages/             # Student, Faculty, Admin, and Public/Auth views
│   │   ├── routes/            # AppRoutes.tsx + ProtectedRoute
│   │   ├── services/          # mockEngine.ts, realtimeClient.ts, adminProfilesCache.ts, reportService.ts
│   │   └── utils/             # api.ts, brevoService.ts, pdfGenerator.ts, excelExport.ts, purchaseOcr.ts, etc.
│   ├── package.json
│   └── vite.config.ts
│
├── middleware.ts              # Vercel Edge Middleware: HMAC-SHA256 signs /api/* requests to Worker
├── vercel.json                # Vercel API rewrites & SPA routing
│
├── workers/track-a/           # Cloudflare Worker backend & D1 migrations
│   ├── src/
│   │   ├── index.ts           # Main router, CORS, edge verification, auth, cron triggers
│   │   ├── auth.ts            # Firebase RS256 JWKS verification & D1 profile RBAC lookup
│   │   ├── rate_limit.ts      # Two-layer pre-auth & post-auth rate limiting
│   │   ├── routes_workflows.ts# Auth/OTP, users, requests/returns, POs, imports, taxonomy, reports
│   │   ├── stock_entries.ts   # Unified stock entry ledger, safe deletion & stock correction
│   │   ├── realtime.ts        # realtime_events D1 store & role/user-scoped incremental feed
│   │   ├── notifications.ts   # D1 notifications + VAPID Web Push delivery + preferences
│   │   ├── reminders.ts       # Scheduled due/overdue return reminders
│   │   ├── cleanup.ts         # Scheduled D1 retention cleanup
│   │   ├── ops_monitor.ts     # API telemetry, cron status & ops alert emails
│   │   ├── email.ts           # Brevo SMTP API client & email_logs tracking
│   │   ├── firebase_admin.ts  # Firebase Admin REST client (reset links, user provisioning/deletion)
│   │   ├── pagination.ts      # Signed cursor pagination
│   │   ├── pdf.ts             # Server-side PDF report generation
│   │   └── db.ts              # AppDB wrapper, edge signature verification, schema helpers
│   ├── migrations/            # Cloudflare D1 SQL migrations (0001–0023)
│   ├── tests/                 # Node.js Worker regression & security test suites
│   └── wrangler.production.jsonc
│
└── docs/                      # System documentation
```

## Technology Stack
- **Frontend**: React 18, TypeScript, Tailwind CSS, Vite, Vite PWA (`generateSW`)
- **Edge Proxy**: Vercel Edge Middleware (`middleware.ts`, HMAC-SHA256 request signing)
- **Backend**: Cloudflare Workers (TypeScript)
- **Database & Storage**: Cloudflare D1 (`ei-hub-soi`), Cloudflare KV (`FILES_KV`)
- **Authentication**: Firebase Authentication (RS256 JWT + JWKS verification)
- **Email & Push**: Brevo SMTP API + Web Push (VAPID)
