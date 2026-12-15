-- Hosted-only automatic kitchen-ticket station and durable ticket queue.
CREATE TABLE kitchen_print_stations (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL,
  device_label TEXT NOT NULL,
  printer_name TEXT NOT NULL DEFAULT '',
  owner_username TEXT NOT NULL,
  owner_display_name TEXT NOT NULL,
  owner_role TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','paused')),
  lease_version INTEGER NOT NULL DEFAULT 1,
  lease_expires_at TEXT NOT NULL,
  paused_reason TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE kitchen_print_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  order_id INTEGER NOT NULL UNIQUE REFERENCES food_orders(id),
  ticket_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','printing','printed','needs_review')),
  claimed_lease_version INTEGER,
  claimed_at TEXT NOT NULL DEFAULT '',
  printed_at TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_kitchen_print_jobs_pending ON kitchen_print_jobs(status, created_at);

CREATE TABLE kitchen_print_handoffs (
  id TEXT PRIMARY KEY NOT NULL,
  station_lease_version INTEGER NOT NULL,
  requester_device_id TEXT NOT NULL,
  requester_device_label TEXT NOT NULL,
  requester_username TEXT NOT NULL,
  requester_display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined')),
  resolved_by TEXT NOT NULL DEFAULT '',
  resolved_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_kitchen_print_handoffs_pending ON kitchen_print_handoffs(status, created_at);
