-- Additive printer recovery state; legacy jobs remain excluded from new sessions.
ALTER TABLE kitchen_print_stations ADD COLUMN session_id TEXT NOT NULL DEFAULT '';
ALTER TABLE kitchen_print_stations ADD COLUMN resume_after TEXT NOT NULL DEFAULT '';
ALTER TABLE kitchen_print_jobs ADD COLUMN session_id TEXT NOT NULL DEFAULT '';
ALTER TABLE kitchen_print_jobs ADD COLUMN attempt_id TEXT NOT NULL DEFAULT '';
ALTER TABLE kitchen_print_jobs ADD COLUMN review_reason TEXT NOT NULL DEFAULT '';
CREATE TABLE kitchen_print_sessions (
 id TEXT PRIMARY KEY NOT NULL, device_id TEXT NOT NULL, owner_username TEXT NOT NULL,
 enabled_at TEXT NOT NULL, stopped_at TEXT NOT NULL DEFAULT '', stop_reason TEXT NOT NULL DEFAULT ''
);
CREATE TABLE kitchen_print_disconnects (
 id TEXT PRIMARY KEY NOT NULL, session_id TEXT NOT NULL, started_at TEXT NOT NULL,
 ended_at TEXT NOT NULL DEFAULT '', received_at TEXT NOT NULL
);
CREATE INDEX idx_print_disconnect_session ON kitchen_print_disconnects(session_id, started_at);
CREATE TABLE kitchen_print_attempts (
 id TEXT PRIMARY KEY NOT NULL, job_id TEXT NOT NULL, device_id TEXT NOT NULL,
 owner_username TEXT NOT NULL, lease_version INTEGER NOT NULL,
 outcome TEXT NOT NULL DEFAULT '', started_at TEXT NOT NULL, finished_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_print_attempt_job ON kitchen_print_attempts(job_id);
