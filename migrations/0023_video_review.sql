CREATE INDEX duplicate_video_duration ON media_metadata(duration_millis,file_id)
WHERE deleted_at IS NULL AND duration_millis>0;
