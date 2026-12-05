# EI HUB TECH — Final Operations Guide

---

## 1. Creating & Managing Tenants (Super Admin)
1. Sign in as a user listed in `platform_admins` (`is_active = 1`).
2. Navigate to `/platform/dashboard`.
3. Click **New Tenant**, enter a unique lowercase `slug`, organization name, primary color, allowed email domains, and optional initial admin email.
4. Use **Suspend** / **Reactivate** / **Archive** / **Restore** for lifecycle management. Permanent deletion requires **Archive** first and slug confirmation; `tenant_kgisl_eihub` is protected from suspension, archival, and deletion.

## 2. Managing Tenant Websites, Branding & Roles (Tenant Admin)
1. Sign in as a tenant `admin` and open `/admin/website` (**Website & Branding**).
2. Configure brand name, primary color, logo URL, allowed email domains, and Brevo sender/reply-to.
3. Under **Website Builder**, select a template, edit hero/sections/contact/footer, and click **Publish** (or **Suspend** / **Restore**). Preview at `/site`.
4. Under **Roles & Permissions** and **Storage & Files**, manage custom roles and tenant file uploads.

## 3. Monitoring Free-Tier Usage
- Monitor D1 daily write volume, Brevo daily email count (`email_logs`), and failed `account_deletion_jobs` from `/platform/dashboard` -> **Jobs & Health**.
