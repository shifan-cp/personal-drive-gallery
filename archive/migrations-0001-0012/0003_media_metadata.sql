CREATE TABLE IF NOT EXISTS media_metadata (
  file_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER,
  width INTEGER,
  height INTEGER,
  duration_millis INTEGER,
  captured_at TEXT,
  drive_created_at TEXT,
  modified_time TEXT,
  capture_date_source TEXT NOT NULL DEFAULT 'unknown',
  needs_embedded_date INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  synced_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS media_metadata_deleted_at_idx ON media_metadata (deleted_at);
CREATE INDEX IF NOT EXISTS media_metadata_synced_at_idx ON media_metadata (synced_at);
