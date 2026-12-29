const LEASE_SECONDS = 90;
const RENEW_MS = 20_000;
// Previous versions used an unprefixed UUID and a fixed 30-minute lease.
// Give those scans five minutes before recovery during a rolling upgrade.
const reclaimable = `(expires <= unixepoch() OR
  (owner NOT LIKE 'v2:%' AND expires - 1800 <= unixepoch() - 300))`;

export class RefreshBusy extends Error {
  constructor() { super("Gallery refresh already running"); }
}

export class RefreshTimeout extends Error {
  constructor() { super("Gallery refresh timed out"); }
}

// Every invocation handles at most one Drive page. A new owner is used
// for each step, even when resuming the same job after a disconnect.
const owns = "EXISTS (SELECT 1 FROM gallery_sync WHERE owner=?1)";
const cleanup = db => ["gallery_stage", "gallery_seen", "gallery_progress"].map(table =>
  db.prepare(`DELETE FROM ${table} WHERE ${owns}`));

export async function refreshStep(env, token, helpers, { job, recoveryOnly = false, afterUpload = false } = {}) {
  const { DB } = env;
  const owner = "v2:" + crypto.randomUUID();
  // The date cron should only continue existing work. Never start a new
  // listing when the previous request already finished.
  if (recoveryOnly) {
    const pending = await DB.prepare(`SELECT 1 FROM gallery_progress
      UNION ALL SELECT 1 FROM gallery_sync WHERE ${reclaimable} LIMIT 1`).first();
    if (!pending) return null;
  }
  const lease = await DB.prepare(`
    INSERT INTO gallery_sync SELECT 1, ?1, unixepoch()+?2
    WHERE ?3=0 OR EXISTS (SELECT 1 FROM gallery_progress)
      OR EXISTS (SELECT 1 FROM gallery_sync WHERE ${reclaimable})
    ON CONFLICT(singleton) DO UPDATE SET owner=excluded.owner, expires=excluded.expires
    WHERE ${reclaimable} RETURNING owner
  `).bind(owner, LEASE_SECONDS, recoveryOnly ? 1 : 0).first();
  if (!lease) {
    if (recoveryOnly) return null;
    throw new RefreshBusy();
  }
  const release = DB.prepare("DELETE FROM gallery_sync WHERE owner=?1").bind(owner);
  const clear = cleanup(DB).map(statement => statement.bind(owner));
  const started = Date.now();
  let finished = false;
  try {
    let progress = await DB.prepare("SELECT *, unixepoch()-updated AS age FROM gallery_progress").first();
    if (job && progress?.job !== job) {
      // Another tab may have completed the same job between continuations.
      return { status:"superseded" };
    }
    if (progress && (afterUpload || progress.root !== env.DRIVE_FOLDER_ID || progress.age > 3600)) progress = null;
    if (!progress) await DB.batch(clear);
    const jobId = progress?.job || crypto.randomUUID();
    const page = (progress?.page || 0) + 1;
    const cursor = progress ? JSON.parse(progress.cursor) : undefined;
    const accessToken = token ?? await helpers.getDriveAccessToken(env);
    const { files, next } = await helpers.nextDrivePage(env, accessToken, cursor);
    const media = [...new Map(files.filter(file => helpers.isSafeMediaMimeType(file.mimeType))
      .map(file => [file.id, file])).values()];
    const changes = media.length ? await changedFiles(env, media, helpers) : [];
    const processed = (progress?.processed || 0) + media.length;
    // Renew only after progress. A stalled step cannot extend its own lease.
    if (Date.now() - started >= RENEW_MS) {
      const renewed = await DB.prepare(`UPDATE gallery_sync SET expires=unixepoch()+?2
        WHERE owner=?1 AND expires>unixepoch() RETURNING owner`).bind(owner, LEASE_SECONDS).first();
      if (!renewed) throw new RefreshTimeout();
    }

    // Check ownership once at transaction entry. Every write is fenced,
    // including cleanup, so an expired request cannot touch its successor.
    const batch = [
      DB.prepare("DELETE FROM gallery_sync WHERE owner=?1 AND expires<=unixepoch()").bind(owner),
      DB.prepare("SELECT owner FROM gallery_sync WHERE owner=?1").bind(owner)
    ];
    if (changes.length) batch.push(DB.prepare(`
      INSERT OR REPLACE INTO gallery_stage(owner,file_id,payload)
      SELECT ?2,json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?3)
      WHERE ${owns}
    `).bind(owner,jobId,JSON.stringify(changes)));
    batch.push(DB.prepare(`INSERT OR REPLACE INTO gallery_seen(page,ids)
      SELECT ?2,?3 WHERE ${owns}`).bind(owner,page,JSON.stringify(media.map(file=>file.id))));
    let countIndex;
    if (next) {
      batch.push(DB.prepare(`INSERT OR REPLACE INTO gallery_progress
        SELECT 1,?2,?3,?4,?5,?6,unixepoch() WHERE ${owns}`)
        .bind(owner,jobId,env.DRIVE_FOLDER_ID,JSON.stringify(next),processed,page));
    } else {
      batch.push(DB.prepare(`
      INSERT INTO media_metadata (
        file_id, name, mime_type, size_bytes, width, height, duration_millis,
        captured_at, drive_created_at, modified_time, capture_date_source,
        needs_embedded_date, identity_key, drive_checksum, deleted_at, synced_at
      ) SELECT file_id,
        json_extract(payload,'$.name'), json_extract(payload,'$.mimeType'),
        json_extract(payload,'$.sizeBytes'), json_extract(payload,'$.width'),
        json_extract(payload,'$.height'), json_extract(payload,'$.durationMillis'),
        json_extract(payload,'$.capturedAt'), json_extract(payload,'$.driveCreatedAt'),
        json_extract(payload,'$.modifiedTime'), json_extract(payload,'$.captureDateSource'),
        json_extract(payload,'$.needsEmbeddedDate'), json_extract(payload,'$.identityKey'),
        json_extract(payload,'$.checksum'), NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now')
      FROM gallery_stage WHERE owner = ?2 AND payload IS NOT NULL
        AND EXISTS (SELECT 1 FROM gallery_sync WHERE owner = ?1)
      ON CONFLICT(file_id) DO UPDATE SET
        name = excluded.name,
        mime_type = excluded.mime_type,
        size_bytes = excluded.size_bytes,
        width = excluded.width,
        height = excluded.height,
        duration_millis = excluded.duration_millis,
        captured_at = excluded.captured_at,
        drive_created_at = excluded.drive_created_at,
        modified_time = excluded.modified_time,
        capture_date_source = excluded.capture_date_source,
        needs_embedded_date = excluded.needs_embedded_date,
        identity_key = excluded.identity_key,
        drive_checksum = excluded.drive_checksum,
        deleted_at = NULL,
        synced_at = excluded.synced_at
      WHERE media_metadata.deleted_at IS NOT NULL
         OR excluded.name IS NOT media_metadata.name
         OR excluded.mime_type IS NOT media_metadata.mime_type
         OR excluded.size_bytes IS NOT media_metadata.size_bytes
         OR excluded.width IS NOT media_metadata.width
         OR excluded.height IS NOT media_metadata.height
         OR excluded.duration_millis IS NOT media_metadata.duration_millis
         OR excluded.captured_at IS NOT media_metadata.captured_at
         OR excluded.drive_created_at IS NOT media_metadata.drive_created_at
         OR excluded.modified_time IS NOT media_metadata.modified_time
         OR excluded.capture_date_source IS NOT media_metadata.capture_date_source
         OR excluded.needs_embedded_date IS NOT media_metadata.needs_embedded_date
         OR excluded.identity_key IS NOT media_metadata.identity_key
         OR excluded.drive_checksum IS NOT media_metadata.drive_checksum
      `).bind(owner,jobId),
      DB.prepare(`
        UPDATE media_metadata SET deleted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE deleted_at IS NULL AND ${owns}
          AND file_id NOT IN (SELECT value FROM gallery_seen, json_each(gallery_seen.ids))
      `).bind(owner),
      DB.prepare("SELECT coalesce(sum(items),0) AS count FROM gallery_months"));
      countIndex = batch.length - 1;
      batch.push(...clear);
    }
    batch.push(release);
    const results = await DB.batch(batch);
    finished = true;
    if (!results[1].results.length) throw new RefreshTimeout();
    if (next) return {status:"pending", job:jobId, processed};
    helpers.invalidateDriveCache();
    return {status:"complete", activeCount:results[countIndex].results[0].count};
  } catch (error) {
    if (!finished) {
      // A rejected listing must be discarded. A network timeout can
      // safely resume from the last committed cursor on the next request.
      if (error instanceof RefreshTimeout) await release.run();
      else await DB.batch([...clear, release]);
      finished = true;
    }
    throw error;
  } finally {
    if (!finished) await release.run();
  }
}

async function changedFiles(env, files, helpers) {
  const existingMedia = await env.DB.prepare(
    `SELECT file_id, name, mime_type, size_bytes, width, height, duration_millis,
            captured_at, drive_created_at, modified_time, capture_date_source,
            needs_embedded_date, identity_key, deleted_at, drive_checksum
     FROM media_metadata WHERE file_id IN (SELECT value FROM json_each(?1))`
  ).bind(JSON.stringify(files.map(file => file.id))).all();
  const existingById = new Map(
    (existingMedia.results || []).map(row => [row.file_id, row])
  );
  const changes = [];
  const { publicFile, nullableNumber, mediaMetadataNeedsWrite, mediaIdentityKey } = helpers;
  for (const file of files) {
    const item = publicFile(file);
    const existing = existingById.get(item.id);
    const unchanged = existing && existing.modified_time === item.modifiedTime &&
      existing.mime_type === item.mimeType && nullableNumber(existing.size_bytes) === nullableNumber(item.sizeBytes);
    if (unchanged && !existing.needs_embedded_date) {
      if (existing.capture_date_source === "embedded" && existing.captured_at) {
        item.capturedAt = existing.captured_at;
        item.captureDateSource = "embedded";
      }
      item.needsEmbeddedDate = false;
    }
    const checksum = file.sha256Checksum || file.md5Checksum || null;
    if (existing?.identity_key && existing.drive_checksum === checksum &&
        !mediaMetadataNeedsWrite(existing, item, existing.identity_key)) continue;
    const identityKey = await mediaIdentityKey(item);
    changes.push([item.id, { ...item, identityKey, checksum, needsEmbeddedDate: Boolean(item.needsEmbeddedDate) }]);
  }
  return changes;
}
