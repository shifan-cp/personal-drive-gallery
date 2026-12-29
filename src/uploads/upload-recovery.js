const files = "https://www.googleapis.com/drive/v3/files";

export async function reserveFileId(token) {
  const response = await fetch(files + "/generateIds?count=1", {
    headers: { Authorization: "Bearer " + token }
  });
  const id = response.ok && (await response.json()).ids?.[0];
  if (!id) throw new Error("Could not reserve a Drive file");
  return id;
}

export async function finishUpload(db, uploadId, fileId, name) {
  await db.prepare(`
    UPDATE upload_sessions SET uploaded_bytes=size_bytes, drive_file_id=?2, uploader_name=?3,
      status='complete', resumable_uri=NULL, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE id=?1 AND status='uploading'
  `).bind(uploadId, fileId, name).run();
}

export async function recoverUpload(db, uploadId, session, name, token) {
  const { size_bytes, drive_file_id, resumable_uri } = session;
  const Authorization = "Bearer " + token;
  let response = await fetch(resumable_uri, {
    method: "PUT", redirect: "manual", body: new Uint8Array(0),
    headers: { Authorization, "Content-Range": "bytes */" + size_bytes }
  });
  if (response.status === 308) {
    const range = response.headers.get("range");
    const match = /^bytes=0-(\d+)$/i.exec(range);
    const offset = range ? Number(match?.[1]) + 1 : 0;
    if (!Number.isSafeInteger(offset) || offset < session.uploaded_bytes || offset >= size_bytes) {
      throw new Error("Unconfirmed offset");
    }
    await db.prepare(`
      UPDATE upload_sessions SET uploaded_bytes=?2
      WHERE id=?1 AND status='uploading' AND uploaded_bytes<=?2
    `).bind(uploadId, offset).run();
  } else {
    // An expired session alone says nothing about whether the final PUT succeeded.
    if ([404,410].includes(response.status) && drive_file_id) {
      response = await fetch(files + "/" + encodeURIComponent(drive_file_id) +
        "?fields=id,size&supportsAllDrives=true", { headers: { Authorization } });
      if (response.status === 404) {
        await db.prepare("UPDATE upload_sessions SET status='failed', resumable_uri=NULL WHERE id=?1 AND status='uploading'")
          .bind(uploadId).run();
        return status(db, uploadId);
      }
    }
    const file = response.ok && await response.json();
    if (!file.id || (drive_file_id && file.id !== drive_file_id) ||
        (file.size != null && Number(file.size) !== size_bytes)) throw new Error("Unconfirmed file");
    await finishUpload(db, uploadId, file.id, name);
  }
  return status(db, uploadId);
}

function status(db, uploadId) {
  return db.prepare("SELECT size_bytes, uploaded_bytes, status FROM upload_sessions WHERE id=?1")
    .bind(uploadId).first();
}
