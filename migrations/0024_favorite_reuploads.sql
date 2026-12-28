-- Keep the checksum on a missing favorite even after deleted metadata is purged.
ALTER TABLE favorites ADD COLUMN missing_checksum TEXT;
CREATE INDEX favorites_by_file ON favorites(file_id);
CREATE INDEX favorites_missing ON favorites(missing_checksum) WHERE missing_checksum IS NOT NULL;

-- Resolve one copy per account. An existing heart on the target wins.
CREATE TRIGGER favorite_resolve AFTER UPDATE OF missing_checksum ON favorites
WHEN NEW.missing_checksum IS NOT NULL AND EXISTS (
  SELECT 1 FROM media_metadata WHERE deleted_at IS NULL AND drive_checksum=NEW.missing_checksum
)
BEGIN
  INSERT INTO favorites(email,file_id,created_at)
    SELECT NEW.email,file_id,NEW.created_at FROM media_metadata
    WHERE deleted_at IS NULL AND drive_checksum=NEW.missing_checksum
    ORDER BY file_id LIMIT 1
    ON CONFLICT(email,file_id) DO NOTHING;
  DELETE FROM favorites WHERE email=NEW.email AND file_id=NEW.file_id;
END;

-- New files can arrive before or after the old ID disappears in a full scan.
CREATE TRIGGER favorite_missing AFTER UPDATE OF deleted_at ON media_metadata
WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
BEGIN
  UPDATE favorites SET missing_checksum=NULLIF(NEW.drive_checksum,'') WHERE file_id=NEW.file_id;
END;

CREATE TRIGGER favorite_arrival AFTER INSERT ON media_metadata
WHEN NEW.deleted_at IS NULL
BEGIN
  UPDATE favorites SET missing_checksum=NULL WHERE file_id=NEW.file_id AND missing_checksum IS NOT NULL;
  UPDATE favorites SET missing_checksum=NEW.drive_checksum WHERE missing_checksum=NEW.drive_checksum;
END;

CREATE TRIGGER favorite_return AFTER UPDATE OF deleted_at,drive_checksum ON media_metadata
WHEN NEW.deleted_at IS NULL AND (OLD.deleted_at IS NOT NULL OR OLD.drive_checksum IS NOT NEW.drive_checksum)
BEGIN
  UPDATE favorites SET missing_checksum=NULL WHERE file_id=NEW.file_id AND missing_checksum IS NOT NULL;
  UPDATE favorites SET missing_checksum=NEW.drive_checksum WHERE missing_checksum=NEW.drive_checksum;
END;

UPDATE favorites SET missing_checksum=(
  SELECT NULLIF(drive_checksum,'') FROM media_metadata
  WHERE file_id=favorites.file_id AND deleted_at IS NOT NULL
);
