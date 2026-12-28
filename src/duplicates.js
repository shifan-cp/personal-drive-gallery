import decode from "jpeg-js/lib/decoder.js";

// Average luminance in 9 x 8 cells, then compare neighboring cells.
// Interleave the 64 comparisons so each band samples the whole frame.
export function fingerprint({width,height,data}) {
  if (width < 9 || height < 8) throw new Error("Small preview");
  const sums = new Float64Array(72), counts = new Uint32Array(72);
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    const cell = Math.floor(y*8/height)*9 + Math.floor(x*9/width);
    const i = (y*width+x)*4;
    sums[cell] += data[i]*0.299 + data[i+1]*0.587 + data[i+2]*0.114;
    counts[cell]++;
  }
  const gray = sums.map((sum,i) => sum/counts[i]);
  const bands = [0,0,0,0];
  let contrast = 0;
  for (let i=0; i<64; i++) {
    const cell = i + Math.floor(i/8);
    const delta = gray[cell+1]-gray[cell];
    contrast += Math.abs(delta);
    const band = (i+Math.floor(i/8))%4;
    bands[band] = bands[band]*2 + Number(delta>0);
  }
  return contrast < 160 ? null : bands;
}

export async function indexPreviews(db, getPreview) {
  // Reserve at least one slot for the ordinary queue while videos catch up.
  const {results} = await db.prepare(`WITH ordinary AS (
    SELECT file_id,checksum FROM duplicate_previews WHERE a IS NULL AND retry_at<=unixepoch()
    ORDER BY retry_at,file_id LIMIT 6
  ), videos AS (
    SELECT p.file_id,p.checksum FROM duplicate_previews p JOIN media_metadata m USING(file_id)
    WHERE p.a IS NULL AND p.retry_at<=unixepoch() AND m.deleted_at IS NULL AND m.mime_type LIKE 'video/%'
    AND EXISTS (SELECT 1 FROM ordinary) ORDER BY p.retry_at,p.file_id LIMIT 5
  )
  SELECT * FROM videos UNION ALL SELECT * FROM ordinary WHERE file_id NOT IN (SELECT file_id FROM videos)
  LIMIT 6`).all();
  if (!results.length) return;
  const writes = [];
  for (const row of results) {
    let bands;
    try {
      const bytes = await getPreview(row.file_id,row.checksum);
      bands = fingerprint(decode(bytes,{useTArray:true,maxMemoryUsageInMB:8,maxResolutionInMP:0.3}));
    } catch {
      // Retry unavailable previews later without blocking the rest of the queue.
    }
    writes.push(db.prepare(`UPDATE duplicate_previews SET a=?,b=?,c=?,d=?,retry_at=unixepoch()+86400
      WHERE file_id=? AND checksum=? AND a IS NULL`)
      .bind(...(bands || [null,null,null,null]),row.file_id,row.checksum));
  }
  await db.batch(writes);
}

// Indexed candidate generation. Only compare signatures sharing at least one
// band. Clear one differing bit per step, keeping at most six differences.
const candidates = ["a","b","c","d"].map(band => `
  SELECT p.file_id AS x,q.file_id AS y FROM duplicate_previews p
  JOIN duplicate_previews q ON p.${band}=q.${band} AND p.file_id<q.file_id
  WHERE p.${band} IS NOT NULL AND q.${band} IS NOT NULL AND p.checksum<>q.checksum`).join(" UNION ");
const differences = ["a","b","c","d"].map((band,i) =>
  `(((p.${band}|q.${band})-(p.${band}&q.${band})) << ${i*16})`).join(" | ");
const pairs = `WITH RECURSIVE candidates AS (${candidates}),
  bits(x,y,mask,n) AS (
    SELECT x,y,${differences},0 FROM candidates
    JOIN duplicate_previews p ON p.file_id=x JOIN duplicate_previews q ON q.file_id=y
    UNION ALL SELECT x,y,mask & (CASE WHEN mask=-9223372036854775808 THEN 0 ELSE mask-1 END),n+1
    FROM bits WHERE n<6 AND mask<>0
  ), matches AS (
    SELECT l.file_id x,r.file_id y,1 exact FROM media_metadata l JOIN media_metadata r
      ON l.drive_checksum=r.drive_checksum AND l.file_id<r.file_id
      WHERE l.deleted_at IS NULL AND r.deleted_at IS NULL AND l.drive_checksum IS NOT NULL
    UNION ALL SELECT x,y,0 FROM bits WHERE mask=0
  )`;
const fields = (alias) => `json_object('id',${alias}.file_id,'name',${alias}.name,'type',${alias}.mime_type,
  'width',${alias}.width,'height',${alias}.height,'bytes',${alias}.size_bytes,'duration',${alias}.duration_millis,
  'day',substr(${alias}.timeline_key,1,10),'version',${alias}.drive_checksum)`;

// Timing alone is weak evidence. Keep these leads out of the standard list.
const videoLeads = `, leads AS (
  SELECT l.file_id x,r.file_id y,-1 exact FROM media_metadata l
  JOIN media_metadata r ON r.duration_millis BETWEEN l.duration_millis-100 AND l.duration_millis+100
  WHERE l.deleted_at IS NULL AND r.deleted_at IS NULL AND l.file_id<r.file_id
    AND l.mime_type LIKE 'video/%' AND r.mime_type LIKE 'video/%'
    AND l.duration_millis>0 AND r.duration_millis>0 AND l.drive_checksum<>r.drive_checksum
    AND (l.duration_millis=r.duration_millis OR
      (substr(l.captured_at,1,10)=substr(r.captured_at,1,10) AND l.captured_at IS NOT NULL
       AND l.width*r.height>0 AND abs(1.0*l.width*r.height-r.width*l.height)<=0.02*l.width*r.height))
  ), ranked AS (
    SELECT x,y,max(exact) exact FROM (SELECT * FROM matches UNION ALL SELECT * FROM leads) GROUP BY x,y
  )`;

// Use the same IST calendar days as the timeline and the private comparison report.
const dayGap = "abs(julianday(substr(l.timeline_key,1,10))-julianday(substr(r.timeline_key,1,10)))";
const spacedClips = `WITH matches AS (
  SELECT l.file_id x,r.file_id y,CASE WHEN l.drive_checksum=r.drive_checksum THEN 1 ELSE -1 END exact
  FROM media_metadata l JOIN media_metadata r
    ON r.duration_millis BETWEEN l.duration_millis-100 AND l.duration_millis+100
  WHERE l.file_id<r.file_id AND l.deleted_at IS NULL AND r.deleted_at IS NULL
    AND l.duration_millis>0 AND r.duration_millis>0
    AND l.mime_type LIKE 'video/%' AND r.mime_type LIKE 'video/%'
    AND ${dayGap} BETWEEN 0 AND 7
)`;

export async function duplicateList(db,offset=0,type="all") {
  const spaced=type==="video-days", videos=type==="video";
  const {results} = await db.prepare(`${spaced?spacedClips:pairs}${videos?videoLeads:""}
    SELECT exact,${spaced?"count(*) OVER () AS totalPairs,"+dayGap+" AS daysApart,":""}
      ${fields("l")} AS leftFile,${fields("r")} AS rightFile FROM ${videos?"ranked":"matches"} m
    JOIN media_metadata l ON l.file_id=m.x JOIN media_metadata r ON r.file_id=m.y
    WHERE l.deleted_at IS NULL AND r.deleted_at IS NULL
    ${videos?`AND l.mime_type LIKE 'video/%' AND r.mime_type LIKE 'video/%' AND ${dayGap} BETWEEN 0 AND 7`:""}
    AND (exact OR (substr(l.mime_type,1,5)=substr(r.mime_type,1,5) AND
      (l.duration_millis IS NULL OR r.duration_millis IS NULL OR abs(l.duration_millis-r.duration_millis)<=1500)))
    AND NOT EXISTS (SELECT 1 FROM duplicate_exclusions e WHERE e.first_id=m.x AND e.second_id=m.y
      AND e.first_checksum=l.drive_checksum AND e.second_checksum=r.drive_checksum)
    ORDER BY exact DESC, abs(l.duration_millis-r.duration_millis),m.x,m.y LIMIT 13 OFFSET ?`).bind(offset).all();
  const stats = await db.prepare(`SELECT count(*) total,count(drive_checksum) AS "indexed",
    (SELECT count(*) FROM media_metadata WHERE deleted_at IS NULL AND mime_type LIKE 'video/%') videos,
    (SELECT count(*) FROM duplicate_previews JOIN media_metadata USING(file_id)
      WHERE a IS NOT NULL AND mime_type LIKE 'video/%') videoPreviews,
    (SELECT count(*) FROM duplicate_previews WHERE a IS NULL AND retry_at<=unixepoch()) pending,
    (SELECT count(*) FROM duplicate_previews WHERE a IS NULL AND retry_at>unixepoch()) deferred
    FROM media_metadata WHERE deleted_at IS NULL`).first();
  return {stats,totalPairs:results[0]?.totalPairs ?? 0,more:results.length>12, pairs:results.slice(0,12).map(row=>({
    daysApart:row.daysApart,
    exact:row.exact===1,timingOnly:row.exact===-1,files:[JSON.parse(row.leftFile),JSON.parse(row.rightFile)]
  }))};
}

export async function reviewPair(db,body) {
  if (!Array.isArray(body?.files) || body.files.length!==2 ||
      !body.files.every(f=>typeof f?.id==="string" && typeof f.version==="string") ||
      !["exclude","undo"].includes(body.action)) return false;
  const [a,b] = body.files;
  const query = body.action==="exclude" ? `
    INSERT OR REPLACE INTO duplicate_exclusions
    SELECT l.file_id,r.file_id,l.drive_checksum,r.drive_checksum FROM media_metadata l,media_metadata r
    WHERE l.file_id=? AND r.file_id=? AND l.drive_checksum=? AND r.drive_checksum=?
    AND l.file_id<r.file_id AND l.deleted_at IS NULL AND r.deleted_at IS NULL` :
    "DELETE FROM duplicate_exclusions WHERE first_id=? AND second_id=? AND first_checksum=? AND second_checksum=?";
  const result = await db.prepare(query).bind(a.id,b.id,a.version,b.version).run();
  return result.meta.changes>0;
}
