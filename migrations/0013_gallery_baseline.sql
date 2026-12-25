-- Fresh installs and databases already migrated through 0012. See README for older databases.

CREATE TABLE IF NOT EXISTS allowed_viewers (
  email TEXT PRIMARY KEY NOT NULL,
  added_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (email = lower(email)),
  CHECK (email LIKE '%@gmail.com')
);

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
  identity_key TEXT,
  synced_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS media_metadata_deleted_at_idx ON media_metadata (deleted_at);

CREATE TABLE IF NOT EXISTS access_requests (
  email TEXT PRIMARY KEY NOT NULL,
  requested_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  resolved_at TEXT,
  requested_by TEXT,
  CHECK (email = lower(email)),
  CHECK (email LIKE '%@gmail.com')
);

CREATE TABLE IF NOT EXISTS favorites (
  email TEXT NOT NULL,
  file_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (email, file_id)
);

CREATE TABLE IF NOT EXISTS notification_preferences (
  email TEXT PRIMARY KEY,
  new_media INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);


CREATE TABLE IF NOT EXISTS upload_sessions (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  uploader_name TEXT,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  uploaded_bytes INTEGER NOT NULL DEFAULT 0,
  resumable_uri TEXT,
  drive_file_id TEXT,
  status TEXT NOT NULL DEFAULT 'initializing',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (status IN ('initializing', 'uploading', 'complete', 'failed'))
);

CREATE TABLE IF NOT EXISTS pending_media_alerts (
  email TEXT PRIMARY KEY NOT NULL,
  revision TEXT NOT NULL
);

CREATE TRIGGER IF NOT EXISTS queue_media_alert AFTER INSERT ON media_metadata
WHEN NEW.deleted_at IS NULL
BEGIN
  INSERT INTO pending_media_alerts(email, revision)
  SELECT email, hex(randomblob(16)) FROM notification_preferences WHERE new_media = 1
  ON CONFLICT(email) DO UPDATE SET revision = excluded.revision;
END;

CREATE TRIGGER IF NOT EXISTS cancel_media_alert AFTER UPDATE OF new_media ON notification_preferences
WHEN NEW.new_media = 0
BEGIN
  DELETE FROM pending_media_alerts WHERE email = NEW.email;
END;

CREATE TRIGGER IF NOT EXISTS revoke_media_alert AFTER DELETE ON allowed_viewers
BEGIN
  DELETE FROM pending_media_alerts WHERE email = OLD.email;
END;

CREATE TABLE IF NOT EXISTS admin_upload_summaries (
  email TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  display_name TEXT,
  photos INTEGER NOT NULL,
  videos INTEGER NOT NULL,
  total_bytes INTEGER NOT NULL,
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  retry_after INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (due_at, email)
);

-- Align completion times to the next 90-minute UTC cron boundary.
CREATE TRIGGER IF NOT EXISTS summarize_completed_upload
AFTER UPDATE OF status ON upload_sessions
WHEN OLD.status = 'uploading' AND NEW.status = 'complete'
BEGIN
  INSERT INTO admin_upload_summaries
    (email, due_at, display_name, photos, videos, total_bytes, first_at, last_at)
  VALUES (
    NEW.email, (unixepoch(NEW.updated_at) / 5400 + 1) * 5400, NEW.uploader_name,
    NEW.mime_type LIKE 'image/%', NEW.mime_type LIKE 'video/%',
    NEW.uploaded_bytes, NEW.updated_at, NEW.updated_at
  )
  ON CONFLICT(due_at, email) DO UPDATE SET
    display_name = coalesce(excluded.display_name, display_name),
    photos = photos + excluded.photos,
    videos = videos + excluded.videos,
    total_bytes = total_bytes + excluded.total_bytes,
    last_at = excluded.last_at;
END;
