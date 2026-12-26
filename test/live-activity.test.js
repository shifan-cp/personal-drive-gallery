import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

test("session log preserves repeat visits, paginates and distinguishes stale and ended visits", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync("migrations/0017_visit_analytics.sql", "utf8"));
  const worker = readFileSync("src/worker.js", "utf8");
  const sql = worker.split('"/api/admin/activity"')[1].split("`")[1];
  db.exec(`
    INSERT INTO website_visit_totals VALUES ('a',2,10,'01'), ('b',1,10,'02'), ('c',1,10,'03');
    INSERT INTO website_visit_sessions VALUES
      ('1','a','01','07',NULL,0), ('2','a','01','08',NULL,0),
      ('3','b','02','04',NULL,0), ('4','c','03','08','09',0);
  `);
  const rows = db.prepare(sql).all({"?1":"05","?2":100});
  assert.deepEqual(rows.map(r => [r.email, r.online]), [["c",0], ["b",0], ["a",1], ["a",1]]);
  assert.equal(rows[0].end_at, "09");
  assert.equal(rows[1].end_at, null);
  assert.deepEqual(db.prepare(sql).all({"?1":"05","?2":rows[1].cursor}), rows.slice(2));
  db.close();
});
