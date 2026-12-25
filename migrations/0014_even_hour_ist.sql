-- IST is UTC+05:30. Round completion down in IST, then advance to the next even hour.
-- Previously queued summaries retain their original deadlines.
DROP TRIGGER IF EXISTS summarize_completed_upload;

CREATE TRIGGER summarize_completed_upload
AFTER UPDATE OF status ON upload_sessions
WHEN OLD.status = 'uploading' AND NEW.status = 'complete'
BEGIN
  INSERT INTO admin_upload_summaries
    (email, due_at, display_name, photos, videos, total_bytes, first_at, last_at)
  VALUES (
    NEW.email, ((unixepoch(NEW.updated_at) + 19800) / 7200 + 1) * 7200 - 19800, NEW.uploader_name,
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
