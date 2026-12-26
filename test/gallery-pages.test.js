import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { applyGalleryMigrations, localD1 } from "../test-support/gallery-db.js";
import { PAGE_SIZE, readGalleryPage } from "../src/gallery-pages.js";
import { scanPendingDates, syncMediaMetadata } from "../src/worker.js";

function setup(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  applyGalleryMigrations(db);
  const DB = localD1(db);
  return { db, DB, read: (query = {}) => readGalleryPage(DB, "me", new URLSearchParams(query)) };
}

test("a 50,000-item gallery returns bounded pages and global totals, including tied timestamps", async t => {
  const { db, read } = setup(t);
  db.exec(`
    WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n < 50000)
    INSERT INTO media_metadata(file_id,name,mime_type,modified_time,size_bytes)
    SELECT printf('%06d',n), 'file', CASE WHEN n%4=0 THEN 'video/mp4' ELSE 'image/jpeg' END,
      CASE WHEN n<=10000 THEN '2023-12-31T18:29:59Z' ELSE '2023-12-31T18:30:00Z' END, 100 FROM numbers;
    INSERT INTO favorites(email,file_id) VALUES ('me','000005'), ('other','000006'), ('me','050000');
  `);
  const first = await read();
  assert.deepEqual(first.summary,{total:50000, sizeBytes:5000000, months:["2024-01","2023-12"], matched:50000});
  assert.equal(first.rows.length,500);
  assert.equal(first.page.size,PAGE_SIZE);
  assert.equal(first.rows[0].favorite,1);
  assert.equal(first.page.newer,null);
  const second = await read({cursor:first.page.older});
  assert.equal(second.rows[0].file_id,"049500");
  assert.deepEqual((await read({cursor:second.page.newer, direction:"newer"})).rows, first.rows);
  const last = await read({direction:"newer"});
  assert.equal(last.rows.at(-1).file_id,"000001");
  assert.equal(last.page.older,null);
  const older = await read({type:"video", date:"2023-12"});
  assert.equal(older.summary.matched,2500);
  assert.equal(older.rows[0].file_id,"010000");
  assert.equal((await read({type:"photo",date:"2024"})).summary.matched,30000);
  const fav = await read({type:"favorite",date:"2023"});
  assert.equal(fav.summary.matched,1);
  assert.deepEqual(fav.rows.map(row=>row.file_id),["000005"]);
  assert.equal(await read({date:"2024-14"}),null);
  assert.equal(await read({type:"invalid"}),null);
});

test("Drive capture times take precedence over conflicting filenames across IST month boundaries", async t => {
  const { DB, read } = setup(t);
  const files = ["IMG-20250201-WA0001.jpg", "IMG_20250201_100000.jpg"].map((name, i) => ({
    id: "capture" + i, name, mimeType: "image/jpeg", size: "40",
    modifiedTime: "2026-03-01T14:00:00Z",
    imageMediaMetadata: { time: "2024-12-31T18:30:0" + i + "Z" }
  }));
  t.mock.method(globalThis, "fetch", async () => Response.json({ files }));
  await syncMediaMetadata({ DB, DRIVE_FOLDER_ID: "gallery" }, "token");
  const { rows, summary } = await read({ date: "2025-01" });
  assert.deepEqual(summary.months, ["2025-01"]);
  assert.deepEqual(rows.map(row => row.file_id), ["capture1", "capture0"]);
  assert.ok(rows.every(row => row.capture_date_source === "drive-capture"));
});

test("month totals follow capture dates, size changes, deletion and restoration", async t => {
  const {db,read}=setup(t);
  db.exec(`
    INSERT INTO media_metadata(file_id,name,mime_type,modified_time) VALUES ('x','sample','image/jpeg','2024-01-01T00:00:00Z');
    INSERT INTO media_metadata(file_id,name,mime_type,modified_time,size_bytes) VALUES ('y','video','video/mp4',NULL,4);
  `);
  assert.deepEqual((await read()).summary,{total:2,matched:2,months:["2024-01"],sizeBytes:null});
  db.exec("UPDATE media_metadata SET size_bytes=8,captured_at='2021-03-01T00:00:00Z',capture_date_source='embedded' WHERE file_id='x'");
  assert.deepEqual((await read()).summary,{total:2,matched:2,months:["2021-03"],sizeBytes:12});
  db.exec("UPDATE media_metadata SET deleted_at='removed' WHERE file_id='x'");
  assert.deepEqual((await read()).summary,{total:1,matched:1,months:[],sizeBytes:4});
  db.exec("UPDATE media_metadata SET deleted_at=NULL WHERE file_id='x';DELETE FROM media_metadata WHERE file_id='y'");
  assert.deepEqual((await read()).summary,{total:1,matched:1,months:["2021-03"],sizeBytes:8});
});

test("scheduled date work is bounded, survives refresh and rechecks changed files", async t => {
  const {db, DB, read}=setup(t);
  const env={DB,DRIVE_FOLDER_ID:"gallery"};
  const files=Array.from({length:10},(_,i)=>({id:"date"+i, name:"IMG-20250303-WA00"+i+".jpg",mimeType:"image/jpeg",modifiedTime:"2026-03-01T14:00:00Z",size:"40"}));
  let ranges=0;
  t.mock.method(globalThis,"fetch",async url=>{
    if (url.includes("alt=media")) {
      ranges++;
      return new Response(new Uint8Array(40),{status:200});
    }
    return Response.json({files});
  });
  await syncMediaMetadata(env,"token");
  assert.deepEqual((await read()).summary.months,["2025-03"]);
  const scan=()=>scanPendingDates(env, async()=>"token");
  assert.equal(await scan(),8);
  assert.equal(ranges,8);
  await syncMediaMetadata(env,"token");
  assert.equal(await scan(),2);
  assert.equal(await scan(),0);
  files[1].modifiedTime="2026-05-12T17:00:00Z";
  await syncMediaMetadata(env,"token");
  assert.equal(await scan(),1);
  assert.equal(db.prepare("SELECT sum(needs_embedded_date) n FROM media_metadata").get().n,0);
});

test("normal, date and media pages use the ordered indexes without sorting all rows", async t => {
  const { db, DB } = setup(t);
  const plans = [];
  const prepare = DB.prepare;
  DB.prepare = sql => {
    const statement = prepare(sql);
    if (sql.includes("ORDER BY m.timeline_key")) {
      const bind = statement.bind;
      statement.bind = (...args) => {
        plans.push(db.prepare("EXPLAIN QUERY PLAN " + sql).all(...args).map(row => row.detail).join(" "));
        return bind(...args);
      };
    }
    return statement;
  };
  for (const query of [{}, {date:"2024-01",cursor:"2024-01-05"}, {type:"video"}, {type:"photo",direction:"newer"}]) {
    await readGalleryPage(DB, "test", new URLSearchParams(query));
  }
  assert.equal(plans.length,4);
  for (const plan of plans) {
    assert.match(plan,/gallery_(kind_)?timeline/);
    assert.doesNotMatch(plan,/TEMP B-TREE/);
  }
});

test("multi-page Drive sync handles nested folders, avoids duplicate writes and hides missing files only after completion",async t=>{
  const {db,DB,read}=setup(t);
  const env={DB,DRIVE_FOLDER_ID:"root"};
  const files=Array.from({length:1251},(_,i)=>({id:"doc"+i,name:"photo"+i,mimeType:"image/jpeg",size:"12",modifiedTime:"2026-02-01T00:00:00Z"}));
  const dirs=Array.from({length:22},(_,i)=>({id:"dir"+i,mimeType:"application/vnd.google-apps.folder"}));
  let requests=0, partial=false;
  t.mock.method(globalThis,"fetch",async input=>{
    requests++;
    const url=new URL(input);
    const q=url.searchParams.get("q");
    if(q.includes("'root'"))return Response.json({files:dirs});
    if(q.includes("'dir20'"))return Response.json({files:[],incompleteSearch:partial});
    if(url.searchParams.get("pageToken"))return Response.json({files:files.slice(999)});
    return Response.json({files:files.slice(0,1000),nextPageToken:"more"});
  });
  const sync=()=>syncMediaMetadata(env,"token");
  assert.equal(await sync(),1251);
  assert.equal(requests,4);
  const changes=()=>db.prepare("SELECT total_changes() n").get().n;
  const before=changes();
  await sync();
  assert.equal(changes(),before);
  files.shift();
  partial=true;
  await assert.rejects(sync,/Incomplete/);
  assert.equal((await read()).summary.total,1251);
  partial=false;
  await sync();
  assert.equal((await read()).summary.total,1250);
});

test("upgrading an existing catalog preserves favorites and puts WhatsApp files on their original local day", async t => {
  const {readFileSync,readdirSync} = await import("node:fs");
  const db = new DatabaseSync(":memory:");
  t.after(()=>db.close());
  const dir = new URL("../migrations/",import.meta.url);
  for (const name of readdirSync(dir).filter(n=>n.endsWith(".sql") && n < "0018").sort()) {
    db.exec(readFileSync(new URL(name,dir),"utf8"));
  }
  db.exec(`
    INSERT INTO media_metadata(file_id,name,mime_type,modified_time,needs_embedded_date,size_bytes)
    VALUES ('a','IMG-20240131-WA0002.jpg','image/jpeg','2026-05-01T00:00:00Z',1,10),
           ('b','VID-20240231-WA0003.mp4','video/mp4','2026-05-01T00:00:00Z',1,20);
    INSERT INTO favorites(email,file_id) VALUES ('me','a');
  `);
  db.exec(readFileSync(new URL("0018_gallery_pages.sql",dir),"utf8"));
  const result=await readGalleryPage(localD1(db),"me",new URLSearchParams("type=favorite&date=2024-01"));
  assert.deepEqual(result.summary,{total:2,sizeBytes:30,months:["2026-05","2024-01"],matched:1});
  assert.equal(result.rows[0].file_id,"a");
  assert.equal(result.rows[0].capture_date_source,"filename");
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
});
