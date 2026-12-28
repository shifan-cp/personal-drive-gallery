ALTER TABLE media_metadata ADD COLUMN drive_checksum TEXT;
CREATE INDEX duplicate_content ON media_metadata(drive_checksum,file_id)
  WHERE deleted_at IS NULL AND drive_checksum IS NOT NULL;

CREATE TABLE duplicate_previews (
  file_id TEXT PRIMARY KEY, checksum TEXT NOT NULL,
  a INTEGER, b INTEGER, c INTEGER, d INTEGER,
  retry_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX duplicate_queue ON duplicate_previews(retry_at,file_id) WHERE a IS NULL;
CREATE INDEX duplicate_a ON duplicate_previews(a,file_id) WHERE a IS NOT NULL;
CREATE INDEX duplicate_b ON duplicate_previews(b,file_id) WHERE b IS NOT NULL;
CREATE INDEX duplicate_c ON duplicate_previews(c,file_id) WHERE c IS NOT NULL;
CREATE INDEX duplicate_d ON duplicate_previews(d,file_id) WHERE d IS NOT NULL;
CREATE TABLE duplicate_exclusions (
  first_id TEXT NOT NULL, second_id TEXT NOT NULL,
  first_checksum TEXT NOT NULL, second_checksum TEXT NOT NULL,
  PRIMARY KEY(first_id,second_id)
);
CREATE TRIGGER duplicate_enqueue AFTER INSERT ON media_metadata
WHEN NEW.drive_checksum IS NOT NULL AND NEW.deleted_at IS NULL
BEGIN
  INSERT INTO duplicate_previews(file_id,checksum) VALUES(NEW.file_id,NEW.drive_checksum);
END;
CREATE TRIGGER duplicate_change AFTER UPDATE OF drive_checksum,deleted_at ON media_metadata
WHEN OLD.drive_checksum IS NOT NEW.drive_checksum OR OLD.deleted_at IS NOT NEW.deleted_at
BEGIN
  DELETE FROM duplicate_previews WHERE file_id=OLD.file_id;
  INSERT INTO duplicate_previews(file_id,checksum)
    SELECT NEW.file_id,NEW.drive_checksum WHERE NEW.drive_checksum IS NOT NULL AND NEW.deleted_at IS NULL;
END;
CREATE TRIGGER duplicate_purge AFTER DELETE ON media_metadata
BEGIN
  DELETE FROM duplicate_previews WHERE file_id=OLD.file_id;
  DELETE FROM duplicate_exclusions WHERE first_id=OLD.file_id OR second_id=OLD.file_id;
END;
CREATE INDEX duplicate_second ON duplicate_exclusions(second_id);
