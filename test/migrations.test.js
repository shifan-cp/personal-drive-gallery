import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

const baseline = readFileSync(new URL("../migrations/0013_gallery_baseline.sql", import.meta.url), "utf8");
const archive = new URL("../archive/migrations-0001-0012/", import.meta.url);

test("the baseline creates only active tables and can be reapplied", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(baseline);
  db.exec(baseline);
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all();
  assert.deepEqual(tables.map(row => row.name), [
    "access_requests", "admin_upload_summaries", "allowed_viewers", "favorites",
    "media_metadata", "notification_preferences", "pending_media_alerts", "upload_sessions"
  ]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='trigger'").get().n, 4);
  assert.deepEqual(db.prepare("PRAGMA table_info(notification_preferences)").all().map(row => row.name),
    ["email", "new_media", "updated_at"]);
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
});

test("the baseline preserves schema and records after all twelve historical migrations", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const files = readdirSync(archive).filter(name => name.endsWith(".sql")).sort();
  assert.equal(files.length, 12);
  for (const file of files) db.exec(readFileSync(new URL(file, archive), "utf8"));
  db.exec(`
    INSERT INTO favorites(email,file_id) VALUES ('member@example.org','photo');
    INSERT INTO notification_preferences(email,new_media,weekly_memories) VALUES ('member@example.org',0,1);
    INSERT INTO activity_log(email,action) VALUES ('member@example.org','favorite');
  `);
  const schema = () => db.prepare("SELECT name,sql FROM sqlite_schema ORDER BY name").all();
  const before = schema();
  const changes = db.prepare("SELECT total_changes() AS n").get().n;
  db.exec(baseline);
  assert.deepEqual(schema(), before);
  assert.equal(db.prepare("SELECT total_changes() AS n").get().n, changes);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("historical migration 0014 groups uploads before conversion to website notices", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(baseline);
  db.exec(readFileSync(new URL("../migrations/0014_even_hour_ist.sql", import.meta.url), "utf8"));
  const midnight = Date.parse("2026-01-02T00:00:00+05:30");
  for (let hour = 0; hour < 24; hour += 2) {
    const boundary = midnight + hour * 3600000;
    for (const delta of [-1000, 0]) {
      const id = String(boundary + delta);
      db.prepare("INSERT INTO upload_sessions(id,email,name,mime_type,size_bytes,status) VALUES (?,?,'photo','image/jpeg',1,'uploading')").run(id,id);
      db.prepare("UPDATE upload_sessions SET status='complete', uploaded_bytes=1, updated_at=? WHERE id=?").run(new Date(boundary + delta).toISOString(), id);
      const row = db.prepare("SELECT due_at FROM admin_upload_summaries WHERE email=?").get(id);
      assert.equal(row.due_at, boundary / 1000 + (delta === 0 ? 7200 : 0));
    }
  }
  db.exec(readFileSync(new URL("../migrations/0015_upload_notices.sql", import.meta.url), "utf8"));
  assert.equal(db.prepare("SELECT sum(photos) AS n FROM upload_totals").get().n, 24);
  assert.equal(db.prepare("SELECT count(*) AS n FROM admin_upload_summaries").get().n, 0);
});
