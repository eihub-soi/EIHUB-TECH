-- Index for fast daily return-reminder deduplication lookups in email_logs
CREATE INDEX IF NOT EXISTS idx_email_logs_template_status
  ON email_logs(template_type, status);
