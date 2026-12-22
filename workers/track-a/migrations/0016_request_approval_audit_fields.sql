-- 0016_request_approval_audit_fields.sql
-- Adds persistent faculty approval/rejection audit trail columns to requests
-- while preserving all existing production records.

ALTER TABLE requests ADD COLUMN approved_by_id VARCHAR(255);
ALTER TABLE requests ADD COLUMN approved_by_name VARCHAR(255);
ALTER TABLE requests ADD COLUMN approved_by_email VARCHAR(255);
ALTER TABLE requests ADD COLUMN approved_at VARCHAR(255);
ALTER TABLE requests ADD COLUMN approval_status VARCHAR(64);
ALTER TABLE requests ADD COLUMN approval_remarks TEXT;

-- Safely backfill existing reviewed requests from profiles without overwriting pending rows
UPDATE requests
SET
  approved_by_id = COALESCE(approved_by_id, reviewed_by),
  approved_by_name = COALESCE(
    approved_by_name,
    (SELECT full_name FROM profiles WHERE profiles.id = requests.reviewed_by LIMIT 1)
  ),
  approved_by_email = COALESCE(
    approved_by_email,
    (SELECT email FROM profiles WHERE profiles.id = requests.reviewed_by LIMIT 1)
  ),
  approved_at = COALESCE(approved_at, reviewed_at),
  approval_status = COALESCE(
    approval_status,
    CASE
      WHEN LOWER(status) = 'rejected' THEN 'Rejected'
      WHEN LOWER(status) IN ('approved', 'overdue', 'partially-returned', 'return-pending', 'return-requested', 'return_requested', 'return-approved', 'return-rejected', 'returned') THEN 'Approved'
      ELSE NULL
    END
  ),
  approval_remarks = COALESCE(approval_remarks, NULLIF(reject_reason, ''))
WHERE reviewed_by IS NOT NULL
   OR LOWER(status) IN ('approved', 'rejected', 'overdue', 'partially-returned', 'return-pending', 'return-requested', 'return_requested', 'return-approved', 'return-rejected', 'returned');
