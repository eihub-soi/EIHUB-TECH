-- 0005: Composite tenant-scoped indexes for fast dashboard, request, return, and overview queries
CREATE INDEX IF NOT EXISTS idx_requests_tenant_requested_at
  ON requests (tenant_id, requested_at DESC);

CREATE INDEX IF NOT EXISTS idx_requests_tenant_student_requested_at
  ON requests (tenant_id, student_id, requested_at DESC);

CREATE INDEX IF NOT EXISTS idx_requests_tenant_return_requested_at
  ON requests (tenant_id, return_requested_at);

CREATE INDEX IF NOT EXISTS idx_return_requests_tenant_submitted_at
  ON return_requests (tenant_id, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_return_requests_tenant_student_submitted_at
  ON return_requests (tenant_id, student_id, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_components_tenant_created_at
  ON components (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_tenant_created_at
  ON purchase_orders (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_tenant_user_created_at
  ON notifications (tenant_id, user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_profiles_tenant_created_at
  ON profiles (tenant_id, created_at);
