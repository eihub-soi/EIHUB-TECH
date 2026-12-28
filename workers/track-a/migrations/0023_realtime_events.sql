-- Safe, backward-compatible migration for global real-time event synchronization
CREATE TABLE IF NOT EXISTS realtime_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL DEFAULT '',
  target_scope TEXT NOT NULL DEFAULT 'staff',
  target_user_id TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_realtime_events_seq_scope
  ON realtime_events (seq, target_scope, target_user_id);
