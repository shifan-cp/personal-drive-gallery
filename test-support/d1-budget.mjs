// Local only. Run with node test-support/d1-budget.mjs.
import { getPlatformProxy } from "wrangler";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { applyGalleryMigrations } from "./gallery-db.js";
import { syncMediaMetadata } from "../src/worker.js";

const mf = await getPlatformProxy({configPath:"wrangler.example.jsonc",persist:false,remoteBindings:false});
try {
  const db = mf.env.DB;
  const schema = new DatabaseSync(":memory:");
  applyGalleryMigrations(schema);
  for (const {sql} of schema.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all()) {
    await db.prepare(sql).run();
  }
  schema.close();
  let reads=0,writes=0,dailyReads=0,dailyWrites=0;
  function record(result) {
    reads+=result.meta.rows_read;
    writes+=result.meta.rows_written;
    return result;
  }
  function wrap(statement) {
    return {statement,bind:(...args)=>wrap(statement.bind(...args)),
      all:async()=>record(await statement.all()),
      first:async()=>record(await statement.all()).results[0]};
  }
  const measured={prepare:sql=>wrap(db.prepare(sql)),
    batch:async list=>(await db.batch(list.map(item=>item.statement))).map(record)};
  const files=Array.from({length:2000},(_,i)=>({
    id:String(i).padStart(5,"0"),name:"sample",mimeType:i%4?"image/jpeg":"video/mp4",
    modifiedTime:"2026-12-01T00:00:00Z",sha256Checksum:"sum"+i,
    videoMediaMetadata:i%4?undefined:{durationMillis:(i%1000)*100}
  }));
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async url=>{
    const params=new URL(url).searchParams;
    const start=Number(params.get("pageToken")), end=start+Number(params.get("pageSize"));
    return Response.json({files:files.slice(start,end), nextPageToken:end<files.length?String(end):undefined});
  };
  try {
    for (const phase of ["initial","unchanged"]) {
      reads=writes=0;
      assert.equal(await syncMediaMetadata({DB:measured,DRIVE_FOLDER_ID:"root"},"test"),2000);
      console.log(phase,{reads,writes});
      const runs=phase==="initial"?1:24;
      dailyReads+=reads*runs;
      dailyWrites+=writes*runs;
      if (phase==="unchanged") assert.ok(writes<300 && reads<30000);
    }
  } finally { globalThis.fetch=originalFetch; }
  console.log("Modeled sync workload",{dailyReads,dailyWrites});
  assert.ok(dailyReads<500000 && dailyWrites<75000);
} finally {
  await mf.dispose();
}
