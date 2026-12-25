CREATE TABLE pending_media_alerts (
  email TEXT PRIMARY KEY NOT NULL,
  revision TEXT NOT NULL
);

CREATE TRIGGER queue_media_alert AFTER INSERT ON media_metadata
WHEN NEW.deleted_at IS NULL
BEGIN
  INSERT INTO pending_media_alerts(email, revision)
  SELECT email, hex(randomblob(16)) FROM notification_preferences WHERE new_media = 1
  ON CONFLICT(email) DO UPDATE SET revision = excluded.revision;
END;

CREATE TRIGGER cancel_media_alert AFTER UPDATE OF new_media ON notification_preferences
WHEN NEW.new_media = 0
BEGIN
  DELETE FROM pending_media_alerts WHERE email = NEW.email;
END;

CREATE TRIGGER revoke_media_alert AFTER DELETE ON allowed_viewers
BEGIN
  DELETE FROM pending_media_alerts WHERE email = OLD.email;
END;
