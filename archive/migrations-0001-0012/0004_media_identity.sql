ALTER TABLE media_metadata ADD COLUMN identity_key TEXT;

CREATE INDEX IF NOT EXISTS media_metadata_identity_key_idx
ON media_metadata (identity_key);
