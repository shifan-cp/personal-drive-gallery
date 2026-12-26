-- Give existing WhatsApp files their India-local day before the first scheduled scan.
UPDATE media_metadata
SET captured_at = substr(name,5,4)||'-'||substr(name,9,2)||'-'||substr(name,11,2)||'T06:30:00.000Z',
    capture_date_source = 'filename'
WHERE needs_embedded_date = 1 AND capture_date_source NOT IN ('embedded','drive-capture')
  AND substr(upper(name),1,4) IN ('IMG-', 'VID-')
  AND upper(substr(name,13,3)) = '-WA'
  AND instr(name,'.') > 16
  AND length(name)-instr(name,'.') BETWEEN 2 AND 5
  AND substr(name,instr(name,'.')+1) NOT GLOB '*[^a-zA-Z0-9]*'
  AND substr(name,16,instr(name,'.')-16) NOT GLOB '*[^0-9]*'
  AND strftime('%Y%m%d',substr(name,5,4)||'-'||substr(name,9,2)||'-'||substr(name,11,2),'+0 days') = substr(name,5,8);

-- The ID makes the cursor unique even for a burst of photos at the same instant.
-- Date-only files come after timed files on the same local day.
ALTER TABLE media_metadata ADD COLUMN timeline_key TEXT GENERATED ALWAYS AS (
  coalesce(CASE
    WHEN capture_date_source = 'filename' THEN strftime('%Y-%m-%d 0', captured_at, '+330 minutes')
    ELSE strftime('%Y-%m-%d 1%H:%M:%f', CASE
      WHEN capture_date_source IN ('embedded','drive-capture') THEN coalesce(captured_at,nullif(modified_time,''),drive_created_at)
      ELSE coalesce(nullif(modified_time,''),drive_created_at,captured_at) END, '+330 minutes')
  END, '0000-00-00 0') || '/' || file_id
) VIRTUAL;

CREATE INDEX gallery_timeline ON media_metadata(timeline_key DESC) WHERE deleted_at IS NULL;
CREATE INDEX gallery_active_ids ON media_metadata(file_id) WHERE deleted_at IS NULL;
CREATE INDEX gallery_kind_timeline ON media_metadata(substr(mime_type,1,5),timeline_key DESC) WHERE deleted_at IS NULL;
CREATE INDEX gallery_pending_dates ON media_metadata(synced_at,file_id)
  WHERE deleted_at IS NULL AND needs_embedded_date = 1;

-- Maintain small monthly totals so browsing does not scan the full media table.
CREATE TABLE gallery_months (
  month TEXT NOT NULL, kind TEXT NOT NULL, items INTEGER NOT NULL,
  bytes INTEGER NOT NULL, missing_sizes INTEGER NOT NULL,
  PRIMARY KEY(month,kind)
);
INSERT INTO gallery_months
SELECT substr(timeline_key,1,7),substr(mime_type,1,5),count(*),coalesce(sum(size_bytes),0),sum(size_bytes IS NULL)
FROM media_metadata WHERE deleted_at IS NULL GROUP BY 1,2;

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
