-- Existing approved viewers should default to receiving new-media emails.
INSERT OR IGNORE INTO notification_preferences (email, new_media)
SELECT email, 1 FROM allowed_viewers;

CREATE TRIGGER IF NOT EXISTS enable_media_alert_for_viewer
AFTER INSERT ON allowed_viewers
BEGIN
  INSERT INTO notification_preferences(email, new_media)
  VALUES (NEW.email, 1)
  ON CONFLICT(email) DO NOTHING;
END;
