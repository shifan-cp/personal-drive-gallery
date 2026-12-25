CREATE TABLE IF NOT EXISTS website_visit_totals (
  email TEXT PRIMARY KEY NOT NULL,
  visit_count INTEGER NOT NULL DEFAULT 0,
  total_seconds INTEGER NOT NULL DEFAULT 0,
  last_visit_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS website_visit_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  start_at TEXT NOT NULL,
  last_pulse_at TEXT NOT NULL,
  end_at TEXT,
  duration_seconds INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS website_visit_sessions_email_idx
ON website_visit_sessions(email);
