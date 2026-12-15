-- Durable, bounded retry scheduling for transient Aiosell no-show failures.
ALTER TABLE bookings ADD COLUMN no_show_pms_attempt_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bookings ADD COLUMN no_show_pms_next_retry_at TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_bookings_no_show_pms_retry
  ON bookings(no_show_pms_status, no_show_pms_next_retry_at);
