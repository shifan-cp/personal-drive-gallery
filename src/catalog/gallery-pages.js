export const PAGE_SIZE = 160;

// Only these fixed SQL fragments vary. All user values are bound parameters.
export async function readGalleryPage(db, email, params) {
  const requested = Number(params.get("limit"));
  const limit = [48, 96].includes(requested) ? requested : PAGE_SIZE;
  const type = params.get("type") || "all";
  const date = params.get("date") || "";
  const cursor = params.get("cursor") || "";
  const newer = params.get("direction") === "newer";
  if (!["all", "photo", "video", "favorite"].includes(type) ||
      (date && !/^\d{4}(-(0[1-9]|1[0-2]))?$/.test(date)) || cursor.length > 300) return null;

  const number = Number(params.get("page") ?? 1);
  if (!Number.isSafeInteger(number) || number < 1 || number > 1000000 ||
      (params.has("page") && (cursor || newer))) return null;
  const offset = (number - 1) * limit;
  const args = [email];
  const where = ["m.deleted_at IS NULL"];
  const kind = type === "photo" ? "image" : type === "video" ? "video" : "";
  if (kind) {
    where.push("substr(m.mime_type,1,5) = ?");
    args.push(kind);
  }
  if (date) {
    where.push("m.timeline_key >= ? AND m.timeline_key < ?");
    args.push(date, date + "~");
  }
  const favorites = type === "favorite";
  const join = favorites ? "JOIN" : "LEFT JOIN";
  // SQLite otherwise favors the deleted_at index, sorting every live record.
  // Favorites start from just the current account's rows instead.
  const index = favorites ? "" : kind ? "INDEXED BY gallery_kind_timeline" : "INDEXED BY gallery_timeline";
  const from = `FROM media_metadata m ${index} ${join} favorites f ON f.email = ? AND f.file_id = m.file_id
                WHERE ${where.join(" AND ")}`;
  const statements = [db.prepare("SELECT month, kind, items, bytes, missing_sizes FROM gallery_months WHERE items > 0 ORDER BY month DESC")];
  if (favorites) statements.push(db.prepare("SELECT count(*) AS n " + from).bind(...args));
  statements.push(db.prepare("SELECT processed FROM gallery_progress WHERE singleton=1"));
  const boundary = cursor ? " AND m.timeline_key " + (newer ? ">" : "<") + " ?" : "";
  if (cursor) args.push(cursor);
  // Adjacent pages still use indexed cursors. Only a direct jump skips rows.
  if (offset) args.push(offset);
  statements.push(db.prepare(`
    SELECT m.file_id, m.timeline_key, m.name, m.mime_type, m.captured_at, m.drive_created_at,
           m.modified_time, m.size_bytes, m.needs_embedded_date, m.capture_date_source,
           m.width, m.height, m.duration_millis, f.file_id IS NOT NULL AS favorite ${from}${boundary}
    ORDER BY m.timeline_key ${newer ? "ASC" : "DESC"} LIMIT ${limit + 1}${offset ? " OFFSET ?" : ""}
  `).bind(...args));

  const result = await db.batch(statements);
  const rows = result.at(-1).results;
  const more = rows.length > limit;
  if (more) rows.pop();
  if (newer) rows.reverse();
  let total = 0, bytes = 0, missing = 0, matched = 0;
  const months = new Set();
  for (const row of result[0].results) {
    if (row.month !== "0000-00") months.add(row.month);
    total += row.items;
    bytes += row.bytes;
    missing += row.missing_sizes;
    if ((!kind || row.kind === kind) && row.month.startsWith(date)) matched += row.items;
  }
  if (favorites) matched = result[1].results[0].n;
  return {
    rows,
    pendingFiles: result.at(-2).results[0]?.processed ?? null,
    summary: { total, sizeBytes: missing ? null : bytes, months: [...months], matched },
    page: {
      size: limit,
      offset: params.has("page") ? offset : undefined,
      newer: (newer ? more : cursor || offset || null) && rows.length ? rows[0].timeline_key : null,
      older: (newer ? cursor : more) && rows.length ? rows.at(-1).timeline_key : null
    }
  };
}
