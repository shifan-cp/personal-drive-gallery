import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import jpeg from "jpeg-js";
import { applyGalleryMigrations, localD1 } from "../test-support/gallery-db.js";
import { syncMediaMetadata } from "../src/worker.js";
import { duplicateList, indexPreviews, reviewPair } from "../src/duplicates.js";
import { qualityLabels } from "../public/duplicates.js";

function setup(t) {
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  applyGalleryMigrations(db);
  return {db, DB:localD1(db)};
}

test("renames, recompression, exclusion, replacement and Drive removal",async t=>{
  const {DB}=setup(t);
  const files=["Camera.jpg","renamed.jpg","IMG-WA001.jpg"].map((name,i)=>({
    id:String(i),name,mimeType:"image/jpeg",size:i===2?"500":"3000",
    modifiedTime:"2026-02-01T00:00:00Z",sha256Checksum:i===2?"small":"large",
    imageMediaMetadata:{width:i===2?640:3200,height:i===2?480:2400}
  }));
  t.mock.method(globalThis,"fetch",async ()=>Response.json({files}));
  const sync=()=>syncMediaMetadata({DB,DRIVE_FOLDER_ID:"root"},"token");
  const list=async()=> (await duplicateList(DB)).pairs;
  await sync();
  assert.deepEqual((await list()).map(p=>p.exact),[true]);
  await indexPreviews(DB,async id=>{
    const width=id==="2"?54:72,height=id==="2"?48:64;
    const data=Buffer.alloc(width*height*4);
    for(let i=0;i<width*height;i++){
      const value=Math.round(120+85*Math.sin((i%width)/width*10+Math.floor(i/width)/height*7));
      data.fill(value,i*4,i*4+3);
    }
    return jpeg.encode({data,width,height},id==="2"?45:95).data;
  });
  const pairs=await list();
  assert.deepEqual(pairs.map(p=>p.exact),[true,false,false]);
  assert.deepEqual(qualityLabels(pairs[1]),["Higher resolution","Lower resolution"]);
  const review={action:"exclude",files:pairs[1].files};
  assert.ok(await reviewPair(DB,review));
  files[2].name="new name.jpg";
  await sync();
  assert.equal((await list()).length,2);
  assert.ok(await reviewPair(DB,{...review,action:"undo"}));
  assert.equal((await list()).length,3);
  files[2].sha256Checksum="replacement";
  await sync();
  assert.equal(await reviewPair(DB,review),false);
  assert.equal((await list()).length,1);
  files.shift();
  await sync();
  assert.equal((await list()).length,0);
});

test("video duration, visual distance and failed preview isolation",async t=>{
  const {db,DB}=setup(t);
  for(let i=1;i<=5;i++) db.prepare("INSERT INTO media_metadata(file_id,name,mime_type,drive_checksum,duration_millis) VALUES(?,?,'video/mp4',?,?)")
    .run(String(i),"clip"+i,String(i),i===3?15000:5000);
  db.exec("UPDATE duplicate_previews SET a=1,b=2,c=3,d=CASE file_id WHEN '2' THEN 32768 WHEN '4' THEN 255 ELSE 0 END WHERE file_id!='5'");
  await indexPreviews(DB,async()=>{throw new Error("no thumbnail")});
  const {stats,pairs}=await duplicateList(DB);
  assert.equal(stats.deferred,1);
  assert.deepEqual(pairs.map(p=>p.files.map(f=>f.id)),[["1","2"]]);
  db.exec("UPDATE media_metadata SET modified_time='2026-01-01'");
  const clips=await duplicateList(DB,0,"video");
  assert.equal(clips.pairs.length,6);
  assert.equal(clips.pairs.filter(p=>p.timingOnly).length,5);
  assert.equal(clips.stats.videoPreviews,4);
  assert.equal(clips.stats.videos,5);
  assert.ok(await reviewPair(DB,{action:"exclude",files:clips.pairs[1].files}));
  assert.equal((await duplicateList(DB,0,"video")).pairs.length,5);
});

test("timing leads require matching dates and aspect ratios for unequal durations",async t=>{
  const {db,DB}=setup(t);
  for(const [id,time,day,width] of [["a",8000,11,720],["b",8040,11,720],["c",8080,12,720],["d",8070,11,400]]) {
    db.prepare("INSERT INTO media_metadata(file_id,name,mime_type,duration_millis,captured_at,width,height,drive_checksum) VALUES(?,?,'video/mp4',?,?,?,1280,?)")
      .run(id,id,time,"2025-01-"+day,width,id);
  }
  assert.equal((await duplicateList(DB)).pairs.length,0);
  const {pairs}=await duplicateList(DB,0,"video");
  assert.deepEqual(pairs.map(p=>p.files.map(f=>f.id)),[["a","b"]]);
  assert.ok(pairs[0].timingOnly);
});

test("weekly video review uses IST dates, inclusive 100 ms, pagination and exclusions",async t=>{
  const {db,DB}=setup(t);
  const insert=db.prepare("INSERT INTO media_metadata(file_id,name,mime_type,duration_millis,modified_time,drive_checksum) VALUES(?,?,'video/mp4',?,?,?)");
  insert.run("a","camera",5000,"2026-01-01T20:00:00Z","a");
  insert.run("b","same day",5007,"2026-01-02","b");
  insert.run("c","copy",5100,"2026-01-09","c");
  insert.run("d","too long",4899,"2026-01-02","d");
  insert.run("e","too late",4900,"2026-01-10","e");
  for(let i=1;i<=10;i++) {
    insert.run("f"+i,"original",6000+i*500,"2026-01-01","f"+i);
    insert.run("g"+i,"copy",6020+i*500,"2026-01-02","g"+i);
  }
  const load=offset=>duplicateList(DB,offset,"video-days");
  const first=await load(0);
  assert.equal(first.totalPairs,13);
  assert.ok(first.more);
  assert.equal(first.pairs[0].daysApart,0);
  assert.equal(first.pairs[0].files[0].day,"2026-01-02");
  const last=await load(12);
  assert.equal(last.pairs[0].daysApart,7);
  await reviewPair(DB,{action:"exclude",files:last.pairs[0].files});
  assert.equal((await load(0)).totalPairs,12);
});
