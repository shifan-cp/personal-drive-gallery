ALTER TABLE upload_sessions ADD COLUMN uploader_name TEXT;

CREATE TABLE admin_upload_summaries (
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
CREATE TRIGGER summarize_completed_upload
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
