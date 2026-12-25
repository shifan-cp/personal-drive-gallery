-- Keep a single running count per uploader. Each admin dismisses their own snapshot.
DROP TRIGGER IF EXISTS summarize_completed_upload;

CREATE TABLE upload_totals (
  email TEXT PRIMARY KEY NOT NULL,
  display_name TEXT,
  photos INTEGER NOT NULL,
  videos INTEGER NOT NULL,
  last_at TEXT NOT NULL
);

CREATE TABLE dismissed_uploads (
  admin_email TEXT NOT NULL,
  uploader TEXT NOT NULL REFERENCES upload_totals(email),
  photos INTEGER NOT NULL,
  videos INTEGER NOT NULL,
  PRIMARY KEY (admin_email, uploader)
);

INSERT INTO upload_totals (email, display_name, photos, videos, last_at)
SELECT email, max(display_name), sum(photos), sum(videos), max(last_at)
FROM admin_upload_summaries GROUP BY email;

-- Pending summaries are now represented by website notices.
DELETE FROM admin_upload_summaries;

CREATE TRIGGER count_completed_upload
AFTER UPDATE OF status ON upload_sessions
WHEN OLD.status = 'uploading' AND NEW.status = 'complete'
BEGIN
  INSERT INTO upload_totals (email, display_name, photos, videos, last_at)
  VALUES (NEW.email, NEW.uploader_name, NEW.mime_type LIKE 'image/%',
          NEW.mime_type LIKE 'video/%', NEW.updated_at)
  ON CONFLICT(email) DO UPDATE SET
    display_name = coalesce(excluded.display_name, display_name),
    photos = photos + excluded.photos,
    videos = videos + excluded.videos,
    last_at = excluded.last_at;
END;

-- Restored Drive items are new again for alert purposes, but ordinary metadata
-- updates must not send duplicate alerts.
CREATE TRIGGER queue_restored_media_alert
AFTER UPDATE OF deleted_at ON media_metadata
WHEN OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL
BEGIN
  INSERT INTO pending_media_alerts(email, revision)
  SELECT email, hex(randomblob(16)) FROM notification_preferences WHERE new_media = 1
  ON CONFLICT(email) DO UPDATE SET revision = excluded.revision;
END;
