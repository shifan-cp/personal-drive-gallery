import { applyGalleryMigrations } from "../test-support/gallery-db.js";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import { deliverMediaAlerts, initializeMediaAlerts } from "../src/worker.js";

test("new media defaults on for viewers and admins and preserves manual opt-outs", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  applyGalleryMigrations(db);
  const env = {
    ADMIN_EMAILS: "admin@gmail.com,off@gmail.com",
    DB: { prepare: sql => ({ bind: value => ({ run: () => db.prepare(sql).run(value) }) }) }
  };
  db.exec(`
    INSERT INTO allowed_viewers(email,added_by) VALUES ('viewer@gmail.com','admin'), ('quiet@gmail.com','admin');
    INSERT INTO notification_preferences(email,new_media) VALUES ('off@gmail.com',0), ('quiet@gmail.com',0);
  `);
  const queued = () => db.prepare("SELECT email FROM pending_media_alerts ORDER BY email").all().map(row => row.email);
  await initializeMediaAlerts(env);
  assert.deepEqual(queued(), []);
  db.exec("INSERT INTO media_metadata(file_id,name,mime_type) VALUES ('1','photo','image/jpeg')");
  assert.deepEqual(queued(), ["admin@gmail.com","viewer@gmail.com"]);
  db.exec(`
    UPDATE notification_preferences SET new_media=0 WHERE email='viewer@gmail.com';
    INSERT INTO allowed_viewers(email,added_by) VALUES ('new@gmail.com','admin');
  `);
  await initializeMediaAlerts(env);
  db.exec("INSERT INTO media_metadata(file_id,name,mime_type) VALUES ('2','video','video/mp4')");
  assert.deepEqual(queued(), ["admin@gmail.com","new@gmail.com"]);
});

test("new media is grouped and emailed only to current subscribers", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  applyGalleryMigrations(db);
  db.exec(`
    INSERT INTO allowed_viewers(email, added_by) VALUES ('viewer@gmail.com','owner'), ('off@gmail.com','owner'), ('cancel@gmail.com','owner');
    INSERT INTO notification_preferences(email,new_media) VALUES ('viewer@gmail.com',1), ('off@gmail.com',0), ('cancel@gmail.com',1), ('removed@gmail.com',1);
    INSERT INTO media_metadata(file_id,name,mime_type) VALUES ('1','a','image/jpeg'), ('2','b','video/mp4');
    UPDATE notification_preferences SET new_media=0 WHERE email='cancel@gmail.com';
  `);
  const DB = { prepare(sql) {
    const stmt = db.prepare(sql);
    const bind = (...args) => ({first: () => stmt.get(...args), run: () => stmt.run(...args)});
    return { bind, all: () => ({results: stmt.all()}) };
  }};
  const messages = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/token")) return Response.json({access_token:"mock"});
    messages.push(Buffer.from(JSON.parse(init.body).raw, "base64url").toString());
    return Response.json({});
  });
  const env = {DB, ADMIN_EMAILS:"owner@gmail.com", GOOGLE_CLIENT_ID:"id", GOOGLE_CLIENT_SECRET:"secret", GMAIL_REFRESH_TOKEN:"mock"};
  await deliverMediaAlerts(env);
  db.exec("UPDATE media_metadata SET name='renamed'");
  await deliverMediaAlerts(env);
  assert.equal(messages.length,1);
  assert.match(messages[0], /To: viewer@gmail\.com\r\n/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM pending_media_alerts").get().n,0);
});
