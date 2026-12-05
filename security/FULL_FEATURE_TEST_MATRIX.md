# EI HUB TECH — Full Feature & Safe Live E2E Test Plan

## 1. Local Automated Feature Verification (`PASS`)

All core workflows are verified locally (`210 passed` in backend pytest; `TEST_EXIT=0` in frontend tests):
- Login, logout, session persistence, Firebase token verification, password reset OOB guard, Brevo OTP flow (mocked).
- Profile sync, 409 identity conflict guard, durable account deletion recovery (`account_deletion_jobs`).
- Component catalog CRUD, borrow request submit/approve/reject/return, QR verification (`request_code` + `verification_token`).
- Purchase orders, invoice OCR import, CSV/Excel bulk component import, PDF receipt/report generation, notifications, activity logs.

---

## 2. Safe Live End-to-End Test Plan (Run Post-Deploy with Test Accounts Only)

> [!IMPORTANT]
> Use dedicated non-production test accounts (`test-student@kgkite.ac.in`, `test-faculty@kgkite.ac.in`, `test-admin@kgkite.ac.in`) and clean up test records afterward. Do **not** alter real student/faculty records or send emails to real users.

1. **Unauthenticated & Health Check:** `GET https://eihub-tech.onrender.com/api/health` -> `200`; `GET /api/profiles` without token -> `401`.
2. **Login, Session Expiration & Logout:** Sign in as `test-student`, refresh page (session persists), sign out (token cleared, protected route redirects to `/`).
3. **Password Recovery:** Submit `test-student` on `/forgot-password`; verify rate-limit & inactive-user handling without spamming real inboxes.
4. **Role Boundaries (Student / Faculty / Admin):**
   - `test-student` calling `/api/admin/profiles` or `/api/imports/purchase/ocr` -> `403`.
   - `test-faculty` calling `/api/admin/system-overview` -> `403`; calling `/api/requests/{id}/approve` -> `200`.
   - `test-admin` accessing User Management, System Overview, and OCR import -> `200`.
5. **Core CRUD & Approvals:** `test-student` submits borrow request for 1 test component -> `test-faculty` approves -> verify QR receipt `/verify/{requestCode}` -> `test-student` requests return -> `test-faculty` processes return.
6. **File Uploads & OCR:** Upload valid test `.csv`/`.xlsx` and test invoice `.png`/`.pdf` as `test-admin`; upload a renamed `.txt` as `.png` and confirm `400` rejection.
7. **Email Notification (Test Recipient Only):** Trigger report email solely to `test-admin@kgkite.ac.in` to confirm Brevo delivery.
