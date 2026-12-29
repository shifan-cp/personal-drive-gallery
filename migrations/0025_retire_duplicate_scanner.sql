-- Stop queue writes without discarding prior admin decisions or favorite checksums.
DROP TRIGGER IF EXISTS duplicate_enqueue;
DROP TRIGGER IF EXISTS duplicate_change;
DROP TRIGGER IF EXISTS duplicate_purge;
DROP INDEX IF EXISTS duplicate_video_duration;
