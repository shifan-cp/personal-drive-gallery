CREATE TABLE access_requests (
  email TEXT PRIMARY KEY NOT NULL,
  requested_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  resolved_at TEXT,
  CHECK (email = lower(email)),
  CHECK (email LIKE '%@gmail.com')
);
