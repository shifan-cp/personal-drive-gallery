import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { applyGalleryMigrations, localD1 } from "../test-support/gallery-db.js";
import { recoverUpload } from "../src/uploads/upload-recovery.js";
import { savedFiles } from "../public/ui/offline.js";

test("offline storage retries after a temporary open failure", async t => {
  let opens = 0;
  globalThis.indexedDB = {open() {
    opens++;
    const req = {error:new Error("temporarily unavailable")};
    queueMicrotask(() => req.onerror());
    return req;
  }};
  t.after(() => { delete globalThis.indexedDB; });
  await assert.rejects(savedFiles(), /temporarily/);
  await assert.rejects(savedFiles(), /temporarily/);
  assert.equal(opens,2);
});

test("Drive progress and lost final acknowledgements reconcile without another upload", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(()=>db.close());
  applyGalleryMigrations(db);
  db.exec(`INSERT INTO upload_sessions(id,email,name,mime_type,size_bytes,status,resumable_uri,drive_file_id)
    VALUES('u','user','photo.jpg','image/jpeg',10,'uploading','https://example.org/session','reserved')`);
  const recover = () => recoverUpload(localD1(db),"u",db.prepare("SELECT * FROM upload_sessions").get(),"User","token");
  let mode = "partial";
  t.mock.method(globalThis,"fetch", async (url,options) => {
    if (url.includes("/files/reserved")) return Response.json({id:"reserved",size:"10"});
    assert.equal(options.headers["Content-Range"],"bytes */10");
    assert.equal(options.body.length,0);
    if (mode === "partial") return new Response(null,{status:308,headers:{range:"bytes=0-5"}});
    if (mode === "offline") throw new Error("offline");
    return new Response(null,{status:404});
  });
  assert.equal((await recover()).uploaded_bytes,6);
  mode = "offline";
  await assert.rejects(recover(),/offline/);
  assert.equal(db.prepare("SELECT status FROM upload_sessions").get().status,"uploading");
  mode = "expired";
  assert.equal((await recover()).status,"complete");
  assert.equal(db.prepare("SELECT photos FROM upload_totals").get().photos,1);
});
