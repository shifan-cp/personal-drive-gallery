-- Replace only the generated sort key and its dependents. Existing rows
-- have identical keys until the next sync identifies timed filenames.
DROP TRIGGER gallery_count_insert;
DROP TRIGGER gallery_count_delete;
DROP TRIGGER gallery_count_update;
DROP INDEX gallery_timeline;
DROP INDEX gallery_kind_timeline;
ALTER TABLE media_metadata DROP COLUMN timeline_key;

ALTER TABLE media_metadata ADD COLUMN timeline_key TEXT GENERATED ALWAYS AS (
  coalesce(CASE
    WHEN capture_date_source = 'filename' THEN strftime('%Y-%m-%d 0', captured_at, '+330 minutes')
    ELSE strftime('%Y-%m-%d 1%H:%M:%f', CASE
      WHEN capture_date_source IN ('embedded','drive-capture','camera-filename') THEN coalesce(captured_at,nullif(modified_time,''),drive_created_at)
      ELSE coalesce(nullif(modified_time,''),drive_created_at,captured_at) END, '+330 minutes')
  END, '0000-00-00 0') || '/' || file_id
) VIRTUAL;

CREATE INDEX gallery_timeline ON media_metadata(timeline_key DESC) WHERE deleted_at IS NULL;
CREATE INDEX gallery_kind_timeline ON media_metadata(substr(mime_type,1,5),timeline_key DESC) WHERE deleted_at IS NULL;

CREATE INDEX gallery_missing_dates ON media_metadata(synced_at,file_id)
  WHERE deleted_at IS NULL AND needs_embedded_date = 1 AND capture_date_source IN ('drive-created','unknown');

CREATE TRIGGER gallery_count_insert AFTER INSERT ON media_metadata WHEN NEW.deleted_at IS NULL BEGIN
  INSERT INTO gallery_months VALUES(substr(NEW.timeline_key,1,7),substr(NEW.mime_type,1,5),1,coalesce(NEW.size_bytes,0),NEW.size_bytes IS NULL)
  ON CONFLICT(month,kind) DO UPDATE SET items=items+1, bytes=bytes+excluded.bytes, missing_sizes=missing_sizes+excluded.missing_sizes;
END;
CREATE TRIGGER gallery_count_delete AFTER DELETE ON media_metadata WHEN OLD.deleted_at IS NULL BEGIN
  UPDATE gallery_months SET items=items-1,bytes=bytes-coalesce(OLD.size_bytes,0),missing_sizes=missing_sizes-(OLD.size_bytes IS NULL)
  WHERE month=substr(OLD.timeline_key,1,7) AND kind=substr(OLD.mime_type,1,5);
END;
CREATE TRIGGER gallery_count_update AFTER UPDATE ON media_metadata
WHEN (OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL)
  OR OLD.size_bytes IS NOT NEW.size_bytes OR OLD.mime_type IS NOT NEW.mime_type
  OR substr(OLD.timeline_key,1,7) <> substr(NEW.timeline_key,1,7)
BEGIN
  UPDATE gallery_months SET items=items-1,bytes=bytes-coalesce(OLD.size_bytes,0),missing_sizes=missing_sizes-(OLD.size_bytes IS NULL)
  WHERE OLD.deleted_at IS NULL AND month=substr(OLD.timeline_key,1,7) AND kind=substr(OLD.mime_type,1,5);
  INSERT INTO gallery_months
  SELECT substr(NEW.timeline_key,1,7),substr(NEW.mime_type,1,5),1,coalesce(NEW.size_bytes,0),NEW.size_bytes IS NULL
  WHERE NEW.deleted_at IS NULL
  ON CONFLICT(month,kind) DO UPDATE SET items=items+1, bytes=bytes+excluded.bytes, missing_sizes=missing_sizes+excluded.missing_sizes;
END;
