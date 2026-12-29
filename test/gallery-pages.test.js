import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { applyGalleryMigrations, localD1 } from "../test-support/gallery-db.js";
import { PAGE_SIZE, readGalleryPage } from "../src/catalog/gallery-pages.js";
import { scanPendingDates, syncMediaMetadata, runRefreshStep } from "../src/worker.js";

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
  assert.equal(first.rows.length,160);
  assert.equal(first.page.size,PAGE_SIZE);
  for (const limit of [48,96,160]) {
    const batch = await read({limit});
    const next = await read({limit, cursor:batch.page.older});
    assert.equal(batch.rows.length,limit);
    assert.equal(batch.page.size,limit);
    const jump = await read({limit, page:3});
    assert.equal(jump.page.offset,limit*2);
    assert.deepEqual(jump.rows,(await read({limit,cursor:next.page.older})).rows);
    assert.deepEqual((await read({limit,cursor:jump.page.newer,direction:"newer"})).rows,next.rows);
    assert.equal(next.rows[0].file_id,String(50000-limit).padStart(6,"0"));
    assert.deepEqual((await read({limit, cursor:next.page.newer,direction:"newer"})).rows,batch.rows);
  }
  assert.equal((await read({limit:"999999"})).rows.length,PAGE_SIZE);
  assert.equal(first.rows[0].favorite,1);
  assert.equal(first.page.newer,null);
  const second = await read({cursor:first.page.older});
  assert.equal(second.rows[0].file_id,"049840");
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
  assert.equal(await scan(),2);
  assert.equal(ranges,2);
  await syncMediaMetadata(env,"token");
  for (let i=0;i<4;i++) assert.equal(await scan(),2);
  assert.equal(ranges,10);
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
  db.exec("CREATE TEMP TRIGGER detect_rewrite BEFORE UPDATE ON media_metadata BEGIN SELECT RAISE(ABORT, 'unexpected rewrite'); END");
  const before=changes();
  await sync();
  assert.ok(changes()-before <= 24); // Checkpoints scale by Drive pages, not the 1,251 files.
  db.exec("DROP TRIGGER detect_rewrite");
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
  for (const name of readdirSync(dir).filter(n=>n.endsWith(".sql") && n >= "0018").sort()) {
    db.exec(readFileSync(new URL(name,dir),"utf8"));
  }
  const result=await readGalleryPage(localD1(db),"me",new URLSearchParams("type=favorite&date=2024-01"));
  assert.deepEqual(result.summary,{total:2,sizeBytes:30,months:["2026-05","2024-01"],matched:1});
  assert.equal(result.rows[0].file_id,"a");
  assert.equal(result.rows[0].capture_date_source,"filename");
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
});

test("a failed scan after 500 staged changes leaves the catalog and totals unchanged", async t => {
  const {db, DB, read} = setup(t);
  const env = {DB, DRIVE_FOLDER_ID:"gallery"};
  const file = {id:"old",name:"old.jpg",mimeType:"image/jpeg",size:"11"};
  const pages = [
    {files:[file]},
    {files:Array.from({length:500},(_,i)=>({...file,id:i ? String(i) : "old",name:"changed.jpg"})),nextPageToken:"next"},
    {files:[],incompleteSearch:true}
  ];
  t.mock.method(globalThis,"fetch",async () => Response.json(pages.shift()));
  await syncMediaMetadata(env,"token");
  const before = await read();
  await assert.rejects(syncMediaMetadata(env,"token"),/Incomplete/);
  assert.deepEqual(await read(),before);
  assert.equal(db.prepare("SELECT count(*) n FROM gallery_stage").get().n,0);
});

test("overlapping refreshes are rejected and an expired lease can be reclaimed", async t => {
  const {db,DB} = setup(t);
  db.exec("INSERT INTO gallery_sync VALUES(1,'expired',0)");
  const sync = () => syncMediaMetadata({DB,DRIVE_FOLDER_ID:"gallery"},"token");
  let calls = 0;
  t.mock.method(globalThis,"fetch",async () => {
    calls++;
    if (calls === 1) await assert.rejects(sync(), /already running/);
    return Response.json({files:[]});
  });
  assert.equal(await sync(),0);
  assert.equal(calls,1);
  assert.equal(db.prepare("SELECT count(*) n FROM gallery_sync").get().n,0);
});

test("a failed removal rolls back newly published files and month totals", async t => {
  const {db,DB,read} = setup(t);
  const sync = () => syncMediaMetadata({DB,DRIVE_FOLDER_ID:"gallery"},"token");
  let id = "old";
  t.mock.method(globalThis,"fetch",async () => Response.json({
    files:[{id,name:id+".jpg",mimeType:"image/jpeg",size:"100"}]
  }));
  await sync();
  const before = await read();
  db.exec("CREATE TRIGGER fail_delete BEFORE UPDATE OF deleted_at ON media_metadata BEGIN SELECT RAISE(ABORT,'removal failed'); END");
  id = "new";
  await assert.rejects(sync(),/removal failed/);
  assert.deepEqual(await read(),before);
});

test("one page per invocation, cron resume and atomic publication across isolates", async t => {
  const { db, DB, read } = setup(t);
  const env = {DB,DRIVE_FOLDER_ID:"root"};
  const advance = options => runRefreshStep(env,"fake",options);
  let requests = 0;
  t.mock.method(globalThis,"fetch",async input => {
    const params = new URL(input).searchParams;
    assert.equal(params.get("pageSize"),"160");
    assert.doesNotMatch(params.get("fields"),/thumbnailLink/);
    requests++;
    const file = {id:"p"+requests,name:"photo",mimeType:"image/jpeg"};
    if (requests === 1) return Response.json({files:[file],nextPageToken:"private-cursor"});
    assert.equal(params.get("pageToken"),"private-cursor");
    return Response.json({files:[file]});
  });
  assert.equal(await advance({recoveryOnly:true}),null);
  const first = await advance();
  assert.equal(first.status,"pending");
  assert.equal(first.processed,1);
  assert.doesNotMatch(JSON.stringify(first),/private-cursor/);
  assert.equal(requests,1);
  assert.equal((await read()).summary.total,0);
  assert.equal((await read()).pendingFiles,1);
  const result = await advance({recoveryOnly:true});
  assert.deepEqual(result,{status:"complete",activeCount:2});
  assert.equal((await read()).pendingFiles,null);
  assert.equal((await read()).summary.total,2);
  assert.equal((await advance({job:first.job})).status,"superseded");
  assert.equal(await advance({recoveryOnly:true}),null);
  assert.equal(requests,2);
  for (const table of ["gallery_sync","gallery_progress","gallery_stage","gallery_seen"]) {
    assert.equal(db.prepare("SELECT count(*) n FROM "+table).get().n,0);
  }
});

test("an expired owner cannot publish or clear another scan's checkpoint", async t => {
  const {db,DB,read}=setup(t);
  const env={DB,DRIVE_FOLDER_ID:"root"};
  t.mock.method(globalThis,"fetch",async () => {
    db.exec("UPDATE gallery_sync SET owner='v2:replacement',expires=unixepoch()+90; INSERT INTO gallery_seen VALUES(9,'[]')");
    return Response.json({files:[{id:"late",name:"late",mimeType:"image/png"}]});
  });
  await assert.rejects(runRefreshStep(env,"fake"),/timed out/);
  assert.equal((await read()).summary.total,0);
  assert.equal(db.prepare("SELECT owner FROM gallery_sync").get().owner,"v2:replacement");
  assert.equal(db.prepare("SELECT page FROM gallery_seen").get().page,9);
});

test("a timeout releases the lock and a later request continues at the last successful page", async t => {
  const {db,DB,read}=setup(t);
  const env={DB,DRIVE_FOLDER_ID:"root"};
  let calls=0;
  t.mock.timers.enable({apis:["setTimeout"]});
  t.mock.method(globalThis,"fetch",async (input,options) => {
    if (++calls === 1) return Response.json({files:[{id:"first",name:"photo",mimeType:"image/png"}],nextPageToken:"resume"});
    assert.equal(new URL(input).searchParams.get("pageToken"),"resume");
    if (calls === 2) {
      t.mock.timers.tick(25001);
      options.signal.throwIfAborted();
    }
    return Response.json({files:[]});
  });
  const first=await runRefreshStep(env,"fake");
  await assert.rejects(runRefreshStep(env,"fake",{job:first.job}),/timed out/);
  assert.equal(db.prepare("SELECT count(*) n FROM gallery_sync").get().n,0);
  assert.equal((await read()).summary.total,0);
  assert.equal((await runRefreshStep(env,"fake")).activeCount,1);
});

test("a new upload restarts a partial listing so earlier folders are checked again", async t => {
  const {DB,read}=setup(t);
  const env={DB,DRIVE_FOLDER_ID:"root"};
  let step=0;
  t.mock.method(globalThis,"fetch",async url=>{
    assert.equal(new URL(url).searchParams.has("pageToken"),false);
    const file={id:"old",name:"old",mimeType:"image/jpeg"};
    if (++step===1) return Response.json({files:[file],nextPageToken:"later"});
    return Response.json({files:[{...file,id:"new"}]});
  });
  const old=await runRefreshStep(env,"fake");
  assert.equal(old.status,"pending");
  const result=await runRefreshStep(env,"fake",{afterUpload:true});
  assert.equal(result.activeCount,1);
  assert.deepEqual((await read()).rows.map(row=>row.file_id),["new"]);
});

test("the recovery cron reclaims abandoned legacy locks but skips recent ones",async t=>{
  const {db,DB}=setup(t);
  const env={DB,DRIVE_FOLDER_ID:"root"};
  db.exec("INSERT INTO gallery_sync VALUES(1,'previous',unixepoch()+1790)");
  const recover=()=>runRefreshStep(env,"fake",{recoveryOnly:true});
  assert.equal(await recover(),null);
  db.exec("UPDATE gallery_sync SET expires=unixepoch()+1400");
  t.mock.method(globalThis,"fetch",async()=>Response.json({files:[]}));
  assert.equal((await recover()).status,"complete");
  assert.equal(await recover(),null);
});
