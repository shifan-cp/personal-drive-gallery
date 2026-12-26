import { readGalleryPage } from "./gallery-pages.js";
import { whatsappFilenameCaptureDate } from "../public/timeline-dates.js";
import { validateUploadBatch } from "../public/upload-validation.js";
import {
  cameraFilenameCaptureDate,
  parseDriveDate,
  readImageCaptureDate,
  readVideoCaptureDate
} from "./media-dates.js";
import {
  normalizeGmailAddress,
  parseAdminEmails,
  resolveGoogleName,
  verifyGoogleIdToken
} from "./google-auth.js";

const encoder = new TextEncoder();
let cachedDriveToken = null;
let cachedDriveTokenExpiresAt = 0;
const embeddedDateCache = new Map();
const MEDIA_DATE_BATCH_SIZE = 8;
const MEDIA_METADATA_RANGE_BYTES = 1024 * 1024;
const SESSION_COOKIE = "gallery_session";
const OAUTH_STATE_COOKIE = "gallery_oauth_state";
const SESSION_MAX_AGE = 60 * 60 * 24 * 7;
const OAUTH_STATE_MAX_AGE = 60 * 10;

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff"
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders }
  });
}

export function parseServiceAccountJson(value) {
  if (typeof value !== "string") throw new Error("SERVICE_ACCOUNT_JSON is not configured");
  const trimmed = value.trim();
  if (!trimmed) throw new Error("SERVICE_ACCOUNT_JSON is empty");
  const candidate = (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
    ? trimmed.slice(1, -1)
    : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    throw new Error("SERVICE_ACCOUNT_JSON is not valid JSON");
  }
}
function b64url(input) {
  const bytes = typeof input === "string" ? encoder.encode(input) : input;
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}
function parseCookies(request) {
  const result = {};
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) result[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return result;
}
async function hmacKey(secret) {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function signSession(payload, secret) {
  const body = b64url(JSON.stringify(payload));
  const key = await hmacKey(secret);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
  return `${body}.${b64url(signature)}`;
}
async function verifySignedPayload(token, secret) {
  if (typeof token !== "string" || !token || !secret) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  try {
    const key = await hmacKey(secret);
    const sig = Uint8Array.from(atob(parts[1].replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - parts[1].length % 4) % 4)), c => c.charCodeAt(0));
    const valid = await crypto.subtle.verify("HMAC", key, sig, encoder.encode(parts[0]));
    if (!valid) return null;
    const body = parts[0].replaceAll("-", "+").replaceAll("_", "/");
    const padded = body + "=".repeat((4 - body.length % 4) % 4);
    const bytes = Uint8Array.from(atob(padded), c => c.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    return payload.exp > Math.floor(Date.now() / 1000) ? payload : null;
  } catch {
    return null;
  }
}
function cookieHeader(name, value, maxAge, request, sameSite = "Strict") {
  const secure = new URL(request.url).protocol === "https:" ? " Secure;" : "";
  return `${name}=${value}; Path=/; HttpOnly;${secure} SameSite=${sameSite}; Max-Age=${maxAge}`;
}
function corsHeaders(request) {
  // Same-origin deployment is recommended. No permissive CORS is enabled.
  return { "vary": "Origin" };
}
function pemToArrayBuffer(pem) {
  const base64 = pem.replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "").replace(/\s/g, "");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}
async function getOwnerDriveAccessToken(env) {
  const uploadRefreshToken = env.UPLOAD_REFRESH_TOKEN || env.DRIVE_REFRESH_TOKEN;
  if (uploadRefreshToken && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        refresh_token: uploadRefreshToken,
        grant_type: "refresh_token"
      })
    });
    const body = await response.json();
    if (!response.ok || !body.access_token) {
      throw new Error(body.error_description || body.error || "Google Drive authorization failed");
    }
    return body.access_token;
  }
  throw new Error("Owner-authorized Google Drive upload credentials are not configured");
}
export async function getDriveAccessToken(env) {
  if (cachedDriveToken && Date.now() < cachedDriveTokenExpiresAt - 60_000) return cachedDriveToken;
  let service;
  try { service = parseServiceAccountJson(env.SERVICE_ACCOUNT_JSON); }
  catch (error) {
    throw error;
  }
  if (!service.client_email || !service.private_key) throw new Error("Service account JSON is missing client_email/private_key");

  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({
    iss: service.client_email,
    scope: "https://www.googleapis.com/auth/drive.readonly",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  }));
  const unsigned = `${header}.${claim}`;
  const key = await crypto.subtle.importKey(
    "pkcs8", pemToArrayBuffer(service.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(unsigned)));
  const assertion = `${unsigned}.${b64url(signature)}`;
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  const body = await response.json();
  if (!response.ok || !body.access_token) throw new Error(`Google token exchange failed (${response.status})`);
  cachedDriveToken = body.access_token;
  cachedDriveTokenExpiresAt = Date.now() + (body.expires_in || 3600) * 1000;
  return cachedDriveToken;
}

async function grantViewerAccess(env, admin, email, ctx) {
  const result = await env.DB.prepare(
    "INSERT INTO allowed_viewers (email, added_by) VALUES (?1, ?2) ON CONFLICT(email) DO NOTHING"
  ).bind(email, admin.email).run();
  await env.DB.prepare(
    "UPDATE access_requests SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE email = ?1"
  ).bind(email).run();
  return json({ ok: true, email });
}

async function sendAccessRequestEmail(env, request, requesterEmail, targetEmail = requesterEmail) {
  const albumUrl = new URL("/", request.url).href;
  const recipients = [...parseAdminEmails(env.ADMIN_EMAILS)].join(", ");
  const subject = "Little Moments gallery access request";
  const text = targetEmail === requesterEmail
    ? [
        "A Gmail account is requesting access to the Little Moments family album.",
        "",
        `Requester: ${requesterEmail}`,
        "",
        "Open the Manage Access panel in the gallery:",
        albumUrl
      ].join("\r\n")
    : [
        "An approved family album viewer is requesting authorization for another Gmail account.",
        "",
        `Requested for: ${targetEmail}`,
        `Requested by: ${requesterEmail}`,
        "",
        "Open the Manage Access panel in the gallery:",
        albumUrl
      ].join("\r\n");
  return sendGalleryEmail(env, recipients, subject, text);
}


async function sendGalleryEmail(env, recipients, subject, text) {
  let accessToken;
  let sender;
  const adminEmails = parseAdminEmails(env.ADMIN_EMAILS);
  if (env.GMAIL_REFRESH_TOKEN && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    sender = normalizeGmailAddress(env.GMAIL_SENDER_EMAIL) ||
      normalizeGmailAddress(env.GMAIL_DELEGATED_USER) ||
      [...adminEmails][0];
    if (!sender) return false;
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: env.GMAIL_REFRESH_TOKEN,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET
      })
    });
    const tokenBody = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenBody.access_token) {
      throw new Error(`Gmail token exchange failed (${tokenResponse.status})`);
    }
    accessToken = tokenBody.access_token;
  } else if (env.GMAIL_SERVICE_ACCOUNT_JSON && env.GMAIL_DELEGATED_USER) {
    const service = parseServiceAccountJson(env.GMAIL_SERVICE_ACCOUNT_JSON);
    if (!service.client_email || !service.private_key) {
      throw new Error("GMAIL_SERVICE_ACCOUNT_JSON is missing client_email/private_key");
    }
    sender = env.GMAIL_DELEGATED_USER;
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claim = b64url(JSON.stringify({
      iss: service.client_email,
      sub: env.GMAIL_DELEGATED_USER,
      scope: "https://www.googleapis.com/auth/gmail.send",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600
    }));
    const unsigned = `${header}.${claim}`;
    const key = await crypto.subtle.importKey(
      "pkcs8", pemToArrayBuffer(service.private_key),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]
    );
    const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(unsigned)));
    const assertion = `${unsigned}.${b64url(signature)}`;
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:jwt-bearer",
        assertion
      })
    });
    const tokenBody = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenBody.access_token) {
      throw new Error(`Gmail token exchange failed (${tokenResponse.status})`);
    }
    accessToken = tokenBody.access_token;
  } else {
    return false;
  }

  const mime = [
    `From: ${sender}`,
    `To: ${recipients}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "",
    text
  ].join("\r\n");
  const encodedMime = b64url(mime);
  const sendResponse = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({ raw: encodedMime })
  });
  if (!sendResponse.ok) {
    throw new Error(`Gmail send failed (${sendResponse.status})`);
  }
  return true;
}

async function driveListPage(token, query, pageToken) {
  const params = new URLSearchParams({
    q: query,
    pageSize: "1000",
    fields: "nextPageToken,incompleteSearch,files(id,name,mimeType,parents,trashed,createdTime,modifiedTime,size,thumbnailLink,imageMediaMetadata(time,width,height),videoMediaMetadata(durationMillis,width,height))"
  });
  if (pageToken) params.set("pageToken", pageToken);
  const response = await fetch(`https://www.googleapis.com/drive/v3/files?${params}`, {
    headers: { authorization: `Bearer ${token}` }
  });
  if (!response.ok) throw new Error(`Drive list failed (${response.status})`);
  return response.json();
}
// Reuse only completed metadata lookups within one Worker isolate. Never cache media or user sessions.
const recentDriveMetadata = new Map();
function rememberDriveFile(token, file) {
  recentDriveMetadata.delete(file.id);
  if (recentDriveMetadata.size >= 2048) recentDriveMetadata.delete(recentDriveMetadata.keys().next().value);
  recentDriveMetadata.set(file.id, { token, file, until: Date.now() + 300000 });
}
async function driveFileMetadata(token, fileId) {
  const cached = recentDriveMetadata.get(fileId);
  if (cached && cached.token === token && cached.until > Date.now()) return cached.file;
  const params = new URLSearchParams({ fields: "id,name,mimeType,parents,trashed,size,modifiedTime,thumbnailLink" });
  const response = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${params}`,
    { headers: { authorization: `Bearer ${token}` } }
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Drive metadata lookup failed (${response.status})`);
  const file = await response.json();
  if (file.id === fileId && !file.trashed) {
    rememberDriveFile(token, file);
  }
  return file;
}
export function isSafeMediaMimeType(mimeType) {
  if (typeof mimeType !== "string") return false;
  const normalized = mimeType.toLowerCase().split(";")[0].trim();
  if (normalized === "image/svg+xml" || normalized === "image/svg") return false;
  return normalized.startsWith("image/") || normalized.startsWith("video/");
}
export async function getMediaFileInGallery(token, folderId, fileId) {
  if (!folderId) throw new Error("DRIVE_FOLDER_ID is not configured");
  const file = await driveFileMetadata(token, fileId);
  if (
    !file ||
    file.trashed ||
    !isSafeMediaMimeType(file.mimeType)
  ) return null;

  const folders = [...(file.parents || [])];
  const seen = new Set([fileId]);
  while (folders.length && seen.size < 500) {
    const folderIdToCheck = folders.shift();
    if (folderIdToCheck === folderId) return file;
    if (seen.has(folderIdToCheck)) continue;
    seen.add(folderIdToCheck);

    const folder = await driveFileMetadata(token, folderIdToCheck);
    if (!folder || folder.trashed || folder.mimeType !== "application/vnd.google-apps.folder") continue;
    folders.push(...(folder.parents || []));
  }
  return null;
}
async function* galleryPages(env, token) {
  const folderId = env.DRIVE_FOLDER_ID;
  if (!folderId) throw new Error("DRIVE_FOLDER_ID is not configured");
  const queue = [folderId];
  const seenFolders = new Set();
  const recent = [];
  const foldersForCache = [];
  while (queue.length) {
    const folders = [];
    while (queue.length && folders.length < 20) {
      const folder = queue.shift();
      if (seenFolders.has(folder)) continue;
      seenFolders.add(folder);
      folders.push(folder);
    }
    if (!folders.length) continue;
    const parents = folders.map(folder => `'${folder.replaceAll("'", "\\'")}' in parents`).join(" or ");
    let pageToken;
    do {
      const data = await driveListPage(token, `(${parents}) and trashed = false`, pageToken);
      if (data.incompleteSearch || !Array.isArray(data.files)) {
        throw new Error("Incomplete Drive listing; keeping existing gallery metadata");
      }
      for (const file of data.files) {
        if (file.mimeType === "application/vnd.google-apps.folder") {
          queue.push(file.id);
          if (foldersForCache.length < 512) foldersForCache.push(file);
        }
      }
      const media = data.files.filter(file => isSafeMediaMimeType(file.mimeType));
      // Bound the metadata cache independently of the library size.
      recent.push(...media);
      if (recent.length > 2048) recent.splice(0, recent.length - 2048);
      yield media;
      pageToken = data.nextPageToken;
    } while (pageToken);
  }
  // Publish completed metadata only when Drive has returned the whole listing.
  recentDriveMetadata.clear();
  for (const file of recent) rememberDriveFile(token, file);
  for (const folder of foldersForCache) rememberDriveFile(token, folder);
}

export async function listGalleryFiles(env, token) {
  const output = [];
  for await (const page of galleryPages(env, token)) output.push(...page);
  return output;
}
function mediaDates(file) {
  const driveCaptureDate = parseDriveDate(file.imageMediaMetadata?.time);
  const driveCreatedDate = parseDriveDate(file.createdTime);
  const cameraDate = cameraFilenameCaptureDate(file.name);
  const filenameDate = whatsappFilenameCaptureDate(file.name);
  return {
    capturedAt: driveCaptureDate || cameraDate || filenameDate || driveCreatedDate,
    driveCreatedAt: driveCreatedDate,
    needsEmbeddedDate: file.mimeType?.startsWith("video/") || !driveCaptureDate,
    captureDateSource: driveCaptureDate ? "drive-capture" : cameraDate ? "camera-filename"
      : filenameDate ? "filename" : driveCreatedDate ? "drive-created" : "unknown"
  };
}
export function captureDate(file) {
  return mediaDates(file).capturedAt;
}
function publicFile(file) {
  return {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    ...mediaDates(file),
    modifiedTime: file.modifiedTime || "",
    sizeBytes: file.size || null,
    width: file.imageMediaMetadata?.width || file.videoMediaMetadata?.width || null,
    height: file.imageMediaMetadata?.height || file.videoMediaMetadata?.height || null,
    durationMillis: file.videoMediaMetadata?.durationMillis || null
  };
}
function publicCachedFile(row) {
  return {
    id: row.file_id,
    favorite: Boolean(row.favorite),
    name: row.name,
    mimeType: row.mime_type,
    capturedAt: row.captured_at || null,
    driveCreatedAt: row.drive_created_at || null,
    modifiedTime: row.modified_time || "",
    sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
    needsEmbeddedDate: Boolean(row.needs_embedded_date),
    captureDateSource: row.capture_date_source || "unknown",
    width: row.width === null ? null : Number(row.width),
    height: row.height === null ? null : Number(row.height),
    durationMillis: row.duration_millis === null ? null : Number(row.duration_millis)
  };
}
function nullableNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
export function mediaMetadataNeedsWrite(existing, item, identityKey) {
  if (!existing || existing.deleted_at !== null) return true;
  return existing.name !== item.name ||
    existing.mime_type !== item.mimeType ||
    nullableNumber(existing.size_bytes) !== nullableNumber(item.sizeBytes) ||
    nullableNumber(existing.width) !== nullableNumber(item.width) ||
    nullableNumber(existing.height) !== nullableNumber(item.height) ||
    nullableNumber(existing.duration_millis) !== nullableNumber(item.durationMillis) ||
    (existing.captured_at || null) !== (item.capturedAt || null) ||
    (existing.drive_created_at || null) !== (item.driveCreatedAt || null) ||
    (existing.modified_time || "") !== (item.modifiedTime || "") ||
    existing.capture_date_source !== item.captureDateSource ||
    Number(existing.needs_embedded_date) !== (item.needsEmbeddedDate ? 1 : 0) ||
    existing.identity_key !== identityKey;
}
async function mediaIdentityKey(item) {
  const identity = {
    name: item.name || "",
    mimeType: item.mimeType || item.mime_type || "",
    sizeBytes: item.sizeBytes ?? item.size_bytes ?? null,
    width: item.width ?? null,
    height: item.height ?? null,
    durationMillis: item.durationMillis ?? item.duration_millis ?? null
  };
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(JSON.stringify(identity))
  );
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function syncMediaMetadata(env, token) {
  if (!env.DB) throw new Error("D1 binding DB is not configured");
  // Keep only the IDs across Drive pages. Defer removals until every page succeeded.
  // Compare against synced_at using the same clock as the metadata writes.
  const { started } = await env.DB.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS started").first();
  const presentIds = new Set();
  let chunk = [];
  for await (const page of galleryPages(env, token)) {
    for (const file of page) {
      if (presentIds.has(file.id)) continue;
      presentIds.add(file.id);
      chunk.push(file);
      if (chunk.length === 500) {
        await writeMediaChunk(env, chunk);
        chunk = [];
      }
    }
  }
  if (chunk.length) await writeMediaChunk(env, chunk);
  let after = "";
  while (true) {
    const { results } = await env.DB.prepare(`
      SELECT file_id FROM media_metadata INDEXED BY gallery_active_ids WHERE deleted_at IS NULL AND file_id > ?1
      ORDER BY file_id LIMIT 1000
    `).bind(after).all();
    const missing = results.filter(row => !presentIds.has(row.file_id)).map(row => row.file_id);
    if (missing.length) {
      await env.DB.prepare(`
        UPDATE media_metadata SET deleted_at = ?1 WHERE deleted_at IS NULL AND synced_at <= ?1
        AND file_id IN (SELECT value FROM json_each(?2))
      `).bind(started, JSON.stringify(missing)).run();
    }
    if (results.length < 1000) break;
    after = results.at(-1).file_id;
  }
  return presentIds.size;
}

async function writeMediaChunk(env, files) {
  const existingMedia = await env.DB.prepare(
    `SELECT file_id, name, mime_type, size_bytes, width, height, duration_millis,
            captured_at, drive_created_at, modified_time, capture_date_source,
            needs_embedded_date, identity_key, deleted_at
     FROM media_metadata WHERE file_id IN (SELECT value FROM json_each(?1))`
  ).bind(JSON.stringify(files.map(file => file.id))).all();
  const existingById = new Map(
    (existingMedia.results || []).map(row => [row.file_id, row])
  );
  const writeStatements = [];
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
    if (existing?.identity_key && !mediaMetadataNeedsWrite(existing, item, existing.identity_key)) continue;
    const identityKey = await mediaIdentityKey(item);
    writeStatements.push(env.DB.prepare(`
      INSERT INTO media_metadata (
        file_id, name, mime_type, size_bytes, width, height, duration_millis,
        captured_at, drive_created_at, modified_time, capture_date_source,
        needs_embedded_date, identity_key, deleted_at, synced_at
      ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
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
    `).bind(
      item.id, item.name, item.mimeType, item.sizeBytes, item.width, item.height,
      item.durationMillis, item.capturedAt, item.driveCreatedAt, item.modifiedTime,
      item.captureDateSource, item.needsEmbeddedDate ? 1 : 0, identityKey
    ));
  }

  for (let index = 0; index < writeStatements.length; index += 100) {
    await env.DB.batch(writeStatements.slice(index, index + 100));
  }
}

// Only the scheduled job reads embedded dates. Store successful checks, including
// files without a capture date, until their Drive version changes.
export async function scanPendingDates(env, getToken = getDriveAccessToken) {
  // Reserve half a batch for items still sorted by upload or modification
  // time. Always advance the ordinary queue even if the same files fail.
  const { results } = await env.DB.prepare(`
    WITH urgent AS (
      SELECT file_id FROM media_metadata INDEXED BY gallery_missing_dates
      WHERE deleted_at IS NULL AND needs_embedded_date = 1 AND capture_date_source IN ('drive-created','unknown')
      ORDER BY synced_at, file_id LIMIT ${MEDIA_DATE_BATCH_SIZE / 2}
    ), pending AS (
      SELECT file_id FROM media_metadata INDEXED BY gallery_pending_dates
      WHERE deleted_at IS NULL AND needs_embedded_date = 1
      ORDER BY synced_at, file_id LIMIT ${MEDIA_DATE_BATCH_SIZE}
    )
    SELECT file_id, mime_type, size_bytes, modified_time FROM media_metadata
    WHERE file_id IN (SELECT file_id FROM urgent UNION ALL SELECT file_id FROM pending)
    ORDER BY file_id IN (SELECT file_id FROM urgent) DESC, synced_at, file_id LIMIT ${MEDIA_DATE_BATCH_SIZE}
  `).all();
  if (!results.length) return 0;
  const token = await getToken(env);
  const updates = [];
  for (const row of results) {
    const file = { id:row.file_id, mimeType:row.mime_type, size:Number(row.size_bytes), modifiedTime:row.modified_time };
    let capturedAt = null;
    let retry = 0;
    try {
      capturedAt = await resolveEmbeddedDate(file, token);
    } catch {
      // Move a transient failure behind pending files instead of blocking the queue.
      retry = 1;
    }
    updates.push(env.DB.prepare(`
      UPDATE media_metadata SET captured_at = coalesce(?1, captured_at),
        capture_date_source = CASE WHEN ?1 IS NULL THEN capture_date_source ELSE 'embedded' END,
        needs_embedded_date = ?2, synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE file_id = ?3 AND modified_time IS ?4 AND size_bytes IS ?5
        AND deleted_at IS NULL AND needs_embedded_date = 1
    `).bind(capturedAt, retry, row.file_id, row.modified_time, row.size_bytes));
  }
  await env.DB.batch(updates);
  return updates.length;
}

async function readDriveRange(token, fileId, start, end) {
  const response = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: {
      authorization: `Bearer ${token}`,
      range: `bytes=${start}-${end}`
    }
  });
  if (response.status === 206) return response.arrayBuffer();
  if (response.ok) {
    await response.body?.cancel();
    return null;
  }
  throw new Error(`Drive metadata range fetch failed (${response.status})`);
}
export async function resolveEmbeddedDate(file, token) {
  const cacheKey = `${file.id}:${file.modifiedTime}:${file.size}`;
  if (embeddedDateCache.has(cacheKey)) return embeddedDateCache.get(cacheKey);

  const size = file.size;
  if (!Number.isSafeInteger(size) || size <= 0) return null;
  const rangeLength = Math.min(size, MEDIA_METADATA_RANGE_BYTES);
  const first = await readDriveRange(token, file.id, 0, rangeLength - 1);
  if (!first) return null;

  let capturedAt = null;
  if (file.mimeType.startsWith("image/")) {
    try {
      capturedAt = await readImageCaptureDate(first);
    } catch (error) {
      console.warn("Could not parse embedded image date", file.id, error);
    }
  } else if (file.mimeType.startsWith("video/")) {
    const chunks = [{ buffer: first, start: 0 }];
    let result = { capturedAt: null, error: null };
    try {
      result = readVideoCaptureDate(chunks);
      capturedAt = result.capturedAt;
    } catch (error) {
      console.warn("Could not parse embedded video date", file.id, error);
    }
    if (!capturedAt && size > rangeLength) {
      const start = Math.max(rangeLength, size - MEDIA_METADATA_RANGE_BYTES);
      const tail = await readDriveRange(token, file.id, start, size - 1);
      if (tail) {
        try {
          result = readVideoCaptureDate([...chunks, { buffer: tail, start }]);
          capturedAt = result.capturedAt;
        } catch (error) {
          console.warn("Could not parse embedded video date", file.id, error);
        }
      }
    }
    if (!capturedAt && result.error) console.warn("Could not parse embedded video date", file.id, result.error);
  }

  if (embeddedDateCache.size >= 2000) {
    embeddedDateCache.delete(embeddedDateCache.keys().next().value);
  }
  embeddedDateCache.set(cacheKey, capturedAt);
  return capturedAt;
}
function redirectResponse(location, cookies = []) {
  const headers = new Headers({ location });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}
function loginRedirect(request, error, cookies = [], details = {}) {
  const url = new URL("/", request.url);
  if (error) url.searchParams.set("error", error);
  if (details.email) url.hash = new URLSearchParams({ email: details.email }).toString();
  if (details.requestSent) url.searchParams.set("request", "sent");
  return redirectResponse(`${url.pathname}${url.search}${url.hash}`, cookies);
}
function randomUrlToken() {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}
async function beginGoogleSignIn(request, env) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.SESSION_SECRET) {
    return loginRedirect(request, "auth-not-configured");
  }
  const requestUrl = new URL(request.url);
  if (
    requestUrl.protocol === "http:" &&
    requestUrl.hostname === "127.0.0.1" &&
    requestUrl.port === "8787"
  ) {
    const localUrl = new URL(request.url);
    localUrl.hostname = "localhost";
    return redirectResponse(localUrl.toString());
  }
  const state = randomUrlToken();
  const nonce = randomUrlToken();
  const verifier = randomUrlToken() + randomUrlToken();
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(verifier))));
  const stateToken = await signSession({
    sub: "google-oauth-state",
    state,
    nonce,
    verifier,
    exp: Math.floor(Date.now() / 1000) + OAUTH_STATE_MAX_AGE
  }, env.SESSION_SECRET);
  const callbackUrl = new URL("/auth/callback", request.url).toString();
  const authorizeUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorizeUrl.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: callbackUrl,
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account"
  }).toString();
  return redirectResponse(authorizeUrl.toString(), [
    cookieHeader(OAUTH_STATE_COOKIE, stateToken, OAUTH_STATE_MAX_AGE, request, "Lax"),
    cookieHeader(SESSION_COOKIE, "", 0, request)
  ]);
}
async function finishGoogleSignIn(request, env) {
  const url = new URL(request.url);
  const clearStateCookie = cookieHeader(OAUTH_STATE_COOKIE, "", 0, request, "Lax");
  const clearSessionCookie = cookieHeader(SESSION_COOKIE, "", 0, request);
  if (url.searchParams.has("error")) return loginRedirect(request, "sign-in-cancelled", [clearStateCookie, clearSessionCookie]);

  const stateToken = parseCookies(request)[OAUTH_STATE_COOKIE];
  const statePayload = await verifySignedPayload(stateToken, env.SESSION_SECRET);
  if (
    !statePayload ||
    statePayload.sub !== "google-oauth-state" ||
    !url.searchParams.get("state") ||
    statePayload.state !== url.searchParams.get("state")
  ) return loginRedirect(request, "sign-in-failed", [clearStateCookie, clearSessionCookie]);

  const code = url.searchParams.get("code");
  if (!code || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return loginRedirect(request, "sign-in-failed", [clearStateCookie, clearSessionCookie]);
  }
  const callbackUrl = new URL("/auth/callback", request.url).toString();
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: callbackUrl,
      grant_type: "authorization_code",
      code_verifier: statePayload.verifier
    })
  });
  const tokens = await tokenResponse.json();
  if (!tokenResponse.ok || typeof tokens.id_token !== "string") {
    throw new Error(`Google token exchange failed (${tokenResponse.status})`);
  }
  const identity = await verifyGoogleIdToken(
    tokens.id_token,
    env.GOOGLE_CLIENT_ID,
    statePayload.nonce
  );
  const admins = parseAdminEmails(env.ADMIN_EMAILS);
  const isAdmin = admins.has(identity.email);
  if (!isAdmin) {
    if (!env.DB) throw new Error("D1 binding DB is not configured");
    const allowed = await env.DB.prepare(
      "SELECT email FROM allowed_viewers WHERE email = ?1"
    ).bind(identity.email).first();
    if (!allowed) {
      return loginRedirect(
        request,
        "not-authorized",
        [clearStateCookie, clearSessionCookie],
        { email: identity.email }
      );
    }
  }
  const session = await signSession({
    sub: "gallery",
    name: await resolveGoogleName(identity, tokens.access_token),
    email: identity.email,
    exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE
  }, env.SESSION_SECRET);
  return redirectResponse("/", [
    cookieHeader(SESSION_COOKIE, session, SESSION_MAX_AGE, request),
    clearStateCookie
  ]);
}
async function getAuthenticatedUser(request, env) {
  const token = parseCookies(request)[SESSION_COOKIE];
  const payload = await verifySignedPayload(token, env.SESSION_SECRET);
  if (payload?.sub !== "gallery" || typeof payload.email !== "string") return null;
  const email = normalizeGmailAddress(payload.email);
  if (!email) return null;
  const name = typeof payload.name === "string" ? payload.name : null;
  if (parseAdminEmails(env.ADMIN_EMAILS).has(email)) return { email, name, isAdmin: true };
  if (!env.DB) throw new Error("D1 binding DB is not configured");
  const allowed = await env.DB.prepare(
    "SELECT email FROM allowed_viewers WHERE email = ?1"
  ).bind(email).first();
  return allowed ? { email, name, isAdmin: false } : null;
}
async function requireAdmin(request, env) {
  const user = await getAuthenticatedUser(request, env);
  return user?.isAdmin ? user : null;
}
function isAdminEmail(email, env) {
  return parseAdminEmails(env.ADMIN_EMAILS).has(email);
}
export function contentDispositionFilename(name) {
  const filename = String(name || "download");
  const fallback = filename.replace(/[^\x20-\x7E]|["\\/:*?<>|;]/g, "_") || "download";
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, character =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
export function largePreviewLink(link, full = false) {
  const suffix = full ? "=s0" : "=s2560";
  const url = new URL(link);
  // Preserve the opaque Drive token and any query parameters.
  if (/=(?:s\d+|w\d+(?:-h\d+)?)(?:-[a-z\d]+)*$/i.test(url.pathname)) {
    url.pathname = url.pathname.replace(/=[^/=]+$/, suffix);
  } else if (url.hostname.endsWith(".googleusercontent.com")) {
    url.pathname += suffix;
  }
  return url.href;
}

export function gridThumbnailVersion(request, file, email) {
  const params = new URL(request.url).searchParams;
  if (!file.thumbnailLink || !file.modifiedTime || params.has("preview") ||
      params.get("v") !== file.modifiedTime ||
      request.headers.get("X-Gallery-Account") !== encodeURIComponent(email)) return null;
  return file.modifiedTime;
}

async function serveMedia(request, env, fileId, thumbnail = false, download = false) {
  const authenticated = await getAuthenticatedUser(request, env);
  if (!authenticated) return json({ error: "Unauthorized" }, 401, { "www-authenticate": "Session" });
  const offlineAccount = request.headers.get("X-Offline-Account");
  if (offlineAccount && offlineAccount !== encodeURIComponent(authenticated.email)) {
    return json({ error: "Account changed" }, 403);
  }

  const token = await getDriveAccessToken(env);
  const file = await getMediaFileInGallery(token, env.DRIVE_FOLDER_ID, fileId);
  if (!file) return json({ error: "Not found" }, 404);

  // Let the player plan byte ranges without opening a second media stream.
  if (request.method === "HEAD") {
    const headers = new Headers({
      "content-type": file.mimeType,
      "accept-ranges": "bytes",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff"
    });
    if (/^\d+$/.test(String(file.size))) headers.set("content-length", String(file.size));
    return new Response(null, { headers });
  }

  // Only confirm a local copy after checking both account and Drive membership.
  const version = thumbnail && gridThumbnailVersion(request, file, authenticated.email);
  if (version && request.headers.get("X-Thumbnail-Version") === version) {
    return new Response(null, { status: 204, headers: {
      "cache-control": "private, no-store", "X-Thumbnail-Version": version
    } });
  }
  let upstream;
  if (thumbnail && !file.thumbnailLink) {
    if (offlineAccount) return json({ error: "Preview unavailable" }, 404);
    if (!file.mimeType.startsWith("image/")) return json({ error: "Thumbnail unavailable" }, 404);
    thumbnail = false;
  }
  if (thumbnail) {
    const preview = new URL(request.url).searchParams.get("preview");
    const link = preview === "large" || preview === "full"
      ? largePreviewLink(file.thumbnailLink, preview === "full")
      : file.thumbnailLink;
    upstream = await fetch(link, { headers: { authorization: `Bearer ${token}` } });
  } else {
    const headers = {};
    const range = request.headers.get("Range");
    if (range) headers.Range = range;
    upstream = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
      headers: { authorization: `Bearer ${token}`, ...headers }
    });
  }
  if (upstream.status === 416) {
    const size = Number(file.size);
    const headers = new Headers({
      "accept-ranges": "bytes",
      "cache-control": "private, no-store"
    });
    if (Number.isSafeInteger(size) && size >= 0) headers.set("content-range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  if (!upstream.ok && upstream.status !== 206) return json({ error: "Unable to fetch media" }, 502);
  const upstreamContentType = upstream.headers.get("content-type");
  const normalizedUpstreamType = String(upstreamContentType || "").toLowerCase().split(";")[0].trim();
  const responseContentType = isSafeMediaMimeType(normalizedUpstreamType)
    ? normalizedUpstreamType
    : String(file.mimeType || "").toLowerCase().split(";")[0].trim();
  if (!isSafeMediaMimeType(responseContentType)) {
    await upstream.body?.cancel();
    return json({ error: "Unsupported media type" }, 415);
  }
  const headers = new Headers({
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "content-type": responseContentType
  });
  if (version && upstream.status === 200 && isSafeMediaMimeType(normalizedUpstreamType) &&
      normalizedUpstreamType.startsWith("image/")) {
    headers.set("X-Thumbnail-Version", version);
  }
  if (!thumbnail) {
    headers.set("accept-ranges", "bytes");
    headers.set("vary", "Range, Cookie");
  }
  for (const name of ["content-length", "content-range", "accept-ranges", "etag", "last-modified"]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (download && !thumbnail) headers.set("content-disposition", contentDispositionFilename(file.name));
  return new Response(upstream.body, { status: upstream.status, headers });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    try {
      if (url.pathname === "/auth/google" && request.method === "GET") {
        return await beginGoogleSignIn(request, env);
      }

      if (url.pathname === "/auth/callback" && request.method === "GET") {
        try {
          return await finishGoogleSignIn(request, env);
        } catch (error) {
          console.error("Google sign-in failed", error);
          const clearState = cookieHeader(OAUTH_STATE_COOKIE, "", 0, request, "Lax");
          const clearSession = cookieHeader(SESSION_COOKIE, "", 0, request);
          return loginRedirect(request, "sign-in-failed", [clearState, clearSession]);
        }
      }

      if (url.pathname === "/api/logout" && request.method === "POST") {
        return json({ ok: true }, 200, {
          "set-cookie": cookieHeader(SESSION_COOKIE, "", 0, request)
        });
      }

      if (url.pathname === "/api/analytics/start" && request.method === "POST") {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ error: "Unauthorized" }, 401);
        if (!env.DB) throw new Error("D1 binding DB is not configured");
        const sessionId = crypto.randomUUID();
        const now = new Date().toISOString();
        await env.DB.batch([
          env.DB.prepare(`
            INSERT INTO website_visit_totals (email, visit_count, total_seconds, last_visit_at)
            VALUES (?1, 1, 0, ?2)
            ON CONFLICT(email) DO UPDATE SET
              visit_count = website_visit_totals.visit_count + 1,
              last_visit_at = excluded.last_visit_at
          `).bind(user.email, now),
          env.DB.prepare(`
            INSERT INTO website_visit_sessions
              (id, email, start_at, last_pulse_at, duration_seconds)
            VALUES (?1, ?2, ?3, ?3, 0)
          `).bind(sessionId, user.email, now)
        ]);
        return json({ ok: true, sessionId });
      }

      if (["/api/analytics/pulse", "/api/analytics/end"].includes(url.pathname) && request.method === "POST") {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ error: "Unauthorized" }, 401);
        const body = await request.json().catch(() => null);
        const ending = url.pathname.endsWith("/end");
        const sessionId = typeof body?.sessionId === "string" ? body.sessionId : "";
        // Older open tabs send a delta. New tabs send cumulative visible time
        // so that a lost, delayed or repeated pulse cannot double-count a visit.
        const cumulative = body?.elapsed !== undefined;
        const seconds = cumulative ? body.elapsed : ending ? 0 : body?.seconds;
        if (!sessionId || !Number.isSafeInteger(seconds) || seconds < 0 || (!cumulative && seconds > 60)) {
          return json({ error: "Invalid analytics session" }, 400);
        }
        const now = new Date().toISOString();
        const [, updated] = await env.DB.batch([
          env.DB.prepare(`
            UPDATE website_visit_totals SET total_seconds = total_seconds + coalesce((
              SELECT max(0, min(unixepoch(?1) - unixepoch(start_at),
                CASE WHEN ?2 THEN ?3 ELSE duration_seconds + ?3 END) - duration_seconds)
              FROM website_visit_sessions WHERE id = ?4 AND email = ?5 AND end_at IS NULL
            ), 0) WHERE email = ?5
          `).bind(now, Number(cumulative), seconds, sessionId, user.email),
          env.DB.prepare(`
            UPDATE website_visit_sessions
            SET duration_seconds = max(duration_seconds, min(unixepoch(?1) - unixepoch(start_at),
                  CASE WHEN ?2 THEN ?3 ELSE duration_seconds + ?3 END)),
                last_pulse_at = max(last_pulse_at, ?1), end_at = ?6
            WHERE id = ?4 AND email = ?5 AND end_at IS NULL
          `).bind(now, Number(cumulative), seconds, sessionId, user.email, ending ? now : null)
        ]);
        if (!updated.meta.changes) {
          const closed = ending && await env.DB.prepare(
            "SELECT 1 FROM website_visit_sessions WHERE id = ?1 AND email = ?2 AND end_at IS NOT NULL"
          ).bind(sessionId, user.email).first();
          if (!closed) return json({ error: "Analytics session not found" }, 404);
        }
        return json({ ok: true });
      }

      if (url.pathname === "/api/me" && request.method === "GET") {
        const user = await getAuthenticatedUser(request, env);
        return json({
          authenticated: Boolean(user),
          name: user?.name || null,
          email: user?.email || null,
          isAdmin: Boolean(user?.isAdmin)
        });
      }

      if (url.pathname === "/api/features" && request.method === "GET") {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ error: "Unauthorized" }, 401);
        if (!env.DB) throw new Error("D1 binding DB is not configured");
        const favorites = await env.DB.prepare("SELECT file_id FROM favorites WHERE email = ?1").bind(user.email).all();
        return json({
          favorites: favorites.results || []
        });
      }

      if (url.pathname === "/api/features" && request.method === "POST") {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ error: "Unauthorized" }, 401);
        if (!env.DB) throw new Error("D1 binding DB is not configured");
        let body;
        try { body = await request.json(); }
        catch { return json({ error: "Invalid feature request" }, 400); }
        const action = body?.action;

        if (action === "favorite") {
          const fileId = typeof body.fileId === "string" ? body.fileId : "";
          if (!fileId) return json({ error: "Select a media item" }, 400);
          const existing = await env.DB.prepare("SELECT file_id FROM favorites WHERE email = ?1 AND file_id = ?2").bind(user.email, fileId).first();
          if (existing) await env.DB.prepare("DELETE FROM favorites WHERE email = ?1 AND file_id = ?2").bind(user.email, fileId).run();
          else await env.DB.prepare("INSERT INTO favorites (email, file_id) VALUES (?1, ?2)").bind(user.email, fileId).run();
          return json({ ok: true, favorited: !existing });
        }

        return json({ error: "Unknown feature action" }, 400);
      }

      if (url.pathname === "/api/upload/start" && request.method === "POST") {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ error: "Unauthorized" }, 401);
        if (!env.DB) throw new Error("D1 binding DB is not configured");
        let body;
        try { body = await request.json(); }
        catch { return json({ error: "Invalid upload details" }, 400); }
        const name = typeof body?.name === "string" ? body.name.trim().slice(0, 255) : "";
        const mimeType = typeof body?.mimeType === "string" ? body.mimeType.split(";")[0].trim().toLowerCase() : "";
        const sizeBytes = Number(body?.sizeBytes);
        // Older clients may omit the timestamp. Never substitute the upload time for a capture date.
        const modifiedTime = Number.isSafeInteger(body?.lastModified) &&
          body.lastModified >= -62135596800000 && body.lastModified <= 253402300799999
          ? new Date(body.lastModified).toISOString() : null;
        if (!name || !mimeType) return json({ error: "Photo or video details are required" }, 400);
        try { validateUploadBatch([{ type: mimeType, size: sizeBytes }]); }
        catch (error) { return json({ error: error.message }, 400); }
        const token = crypto.randomUUID();
        await env.DB.prepare(
          "INSERT INTO upload_sessions (id, email, name, mime_type, size_bytes, status) VALUES (?1, ?2, ?3, ?4, ?5, 'initializing')"
        ).bind(token, user.email, name, mimeType, sizeBytes).run();
        try {
          const accessToken = await getOwnerDriveAccessToken(env);
          const response = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json; charset=UTF-8",
              "X-Upload-Content-Type": mimeType,
              "X-Upload-Content-Length": String(sizeBytes)
            },
            body: JSON.stringify({
              name,
              mimeType,
              ...(modifiedTime ? { modifiedTime } : {}),
              ...((env.UPLOAD_FOLDER_ID || env.DRIVE_FOLDER_ID) ? { parents: [env.UPLOAD_FOLDER_ID || env.DRIVE_FOLDER_ID] } : {})
            })
          });
          const location = response.headers.get("location");
          if (!response.ok || !location) throw new Error("Upload initialization failed");
          await env.DB.prepare(
            "UPDATE upload_sessions SET resumable_uri = ?1, status = 'uploading', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?2"
          ).bind(location, token).run();
          return json({ ok: true, uploadId: token });
        } catch {
          await env.DB.prepare(
            "UPDATE upload_sessions SET status = 'failed', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?1"
          ).bind(token).run();
          return json({ error: "Could not start the upload. Please retry." }, 502);
        }
      }

      if (url.pathname === "/api/upload/chunk" && request.method === "PUT") {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ error: "Unauthorized" }, 401);
        if (!env.DB) throw new Error("D1 binding DB is not configured");
        const uploadId = url.searchParams.get("uploadId");
        const offset = Number(url.searchParams.get("offset") || NaN);
        if (!uploadId || !Number.isSafeInteger(offset) || offset < 0) {
          return json({ error: "Invalid upload chunk" }, 400);
        }
        const session = await env.DB.prepare(
          "SELECT email, mime_type, size_bytes, uploaded_bytes, resumable_uri, status FROM upload_sessions WHERE id = ?1"
        ).bind(uploadId).first();
        if (!session) return json({ error: "Upload session not found" }, 404);
        if (session.email !== user.email) return json({ error: "Unauthorized upload session" }, 403);
        if (session.status !== "uploading" || !session.resumable_uri) {
          return json({ error: "Upload session is no longer active" }, 409);
        }
        if (offset !== Number(session.uploaded_bytes)) {
          return json({ error: "Upload chunk is out of sequence", expected: Number(session.uploaded_bytes), received: offset }, 409);
        }
        const bytes = new Uint8Array(await request.arrayBuffer());
        if (!bytes.length || bytes.length > 8 * 1024 * 1024) {
          return json({ error: "Upload chunks must be between 1 byte and 8 MB" }, 400);
        }
        const end = offset + bytes.length - 1;
        if (end >= Number(session.size_bytes)) return json({ error: "Upload content does not match the declared size" }, 400);
        try {
          const accessToken = await getOwnerDriveAccessToken(env);
          const response = await fetch(session.resumable_uri, {
            method: "PUT",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": session.mime_type,
              "Content-Length": String(bytes.length),
              "Content-Range": `bytes ${offset}-${end}/${session.size_bytes}`
            },
            body: bytes
          });
          const uploadedBytes = offset + bytes.length;
          if (response.status === 308) {
            const range = /^bytes=0-(\d+)$/i.exec(response.headers.get("range") || "");
            const confirmed = range ? Number(range[1]) + 1 : 0;
            if (confirmed <= offset || confirmed > uploadedBytes || confirmed >= Number(session.size_bytes)) {
              throw new Error("Invalid upload acknowledgement");
            }
            await env.DB.prepare(
              "UPDATE upload_sessions SET uploaded_bytes = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?2"
            ).bind(confirmed, uploadId).run();
            return json({ ok: true, uploadedBytes: confirmed, complete: false });
          }
          if (!response.ok || uploadedBytes !== Number(session.size_bytes)) throw new Error("Upload transfer failed");
          const uploaded = await response.json();
          if (!uploaded?.id) throw new Error("Missing uploaded file");
          await env.DB.prepare(
            "UPDATE upload_sessions SET uploaded_bytes = ?1, drive_file_id = ?2, uploader_name = ?4, status = 'complete', resumable_uri = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?3"
          ).bind(uploadedBytes, uploaded.id, uploadId, user.name).run();
          return json({ ok: true, uploadedBytes, complete: true });
        } catch {
          await env.DB.prepare(
            "UPDATE upload_sessions SET status = 'failed', resumable_uri = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?1 AND status = 'uploading'"
          ).bind(uploadId).run();
          return json({ error: "Upload interrupted. Please retry." }, 502);
        }
      }

      if (url.pathname === "/api/upload/status" && request.method === "GET") {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ error: "Unauthorized" }, 401);
        const uploadId = url.searchParams.get("uploadId");
        const session = await env.DB.prepare(
          "SELECT email, size_bytes, uploaded_bytes, status FROM upload_sessions WHERE id = ?1"
        ).bind(uploadId).first();
        if (!session) return json({ error: "Upload session not found" }, 404);
        if (session.email !== user.email) return json({ error: "Unauthorized upload session" }, 403);
        const { size_bytes, uploaded_bytes, status } = session;
        return json({ size_bytes, uploaded_bytes, status });
      }

      if (url.pathname === "/api/admin/upload-notices/dismiss" && request.method === "POST") {
        const admin = await requireAdmin(request, env);
        if (!admin) return json({ error: "Unauthorized" }, 401);
        const body = await request.json().catch(() => null);
        const uploader = normalizeGmailAddress(body?.email);
        if (!uploader || ![body.photos, body.videos].every(n => Number.isSafeInteger(n) && n >= 0)) {
          return json({ error: "Invalid upload notice" }, 400);
        }
        // Only acknowledge what was displayed. Later arrivals stay visible.
        await env.DB.prepare(`
          INSERT INTO dismissed_uploads (admin_email, uploader, photos, videos)
          SELECT ?1, email, ?3, ?4 FROM upload_totals
          WHERE email = ?2 AND photos >= ?3 AND videos >= ?4
          ON CONFLICT(admin_email, uploader) DO UPDATE SET
            photos = max(dismissed_uploads.photos, excluded.photos),
            videos = max(dismissed_uploads.videos, excluded.videos)
        `).bind(admin.email, uploader, body.photos, body.videos).run();
        return json({ ok: true });
      }

      if (url.pathname === "/api/admin/activity" && request.method === "GET") {
        if (!await requireAdmin(request, env)) return json({ error: "Unauthorized" }, 401);
        const activity = await env.DB.prepare(`
          SELECT email, start_at, last_pulse_at, end_at, duration_seconds,
            (end_at IS NULL AND last_pulse_at >= ?1) AS online,
            rowid AS cursor
          FROM website_visit_sessions
          WHERE rowid < ?2
          ORDER BY rowid DESC LIMIT 101
        `).bind(new Date(Date.now() - 25000).toISOString(),
          Number(url.searchParams.get("before")) || Number.MAX_SAFE_INTEGER).all();
        return Response.json({ activity: activity.results || [] }, {
          headers: { "Cache-Control": "private, no-store" }
        });
      }

      if (url.pathname === "/api/admin/viewers") {
        const admin = await requireAdmin(request, env);
        if (!admin) return json({ error: "Unauthorized" }, 401);
        if (!env.DB) throw new Error("D1 binding DB is not configured");
        if (request.method === "GET") {
          const result = await env.DB.prepare(
            "SELECT email, added_by, created_at FROM allowed_viewers ORDER BY created_at DESC"
          ).all();
          const notices = await env.DB.prepare(`
            SELECT u.email, u.display_name, u.photos, u.videos,
              u.photos - coalesce(d.photos, 0) AS new_photos,
              u.videos - coalesce(d.videos, 0) AS new_videos
            FROM upload_totals u LEFT JOIN dismissed_uploads d
              ON d.uploader = u.email AND d.admin_email = ?1
            WHERE u.photos > coalesce(d.photos, 0) OR u.videos > coalesce(d.videos, 0)
            ORDER BY u.last_at DESC
          `).bind(admin.email).all();
          let requests = { results: [] };
          let accessRequestsTableAvailable = true;
          try {
            requests = await env.DB.prepare(
              "SELECT email, requested_at, requested_by FROM access_requests WHERE resolved_at IS NULL ORDER BY requested_at DESC"
            ).all();
          } catch (error) {
            accessRequestsTableAvailable = false;
            console.error("Access-request table is unavailable; migration 0007 may be required", error);
          }
          return json({
            admins: [...parseAdminEmails(env.ADMIN_EMAILS)],
            viewers: result.results || [],
            uploadNotices: notices.results || [],
            accessRequests: requests.results || [],
            accessRequestsTableAvailable
          });
        }
        if (request.method === "POST") {
          let body;
          try { body = await request.json(); }
          catch { return json({ error: "Enter a valid Gmail address" }, 400); }
          const email = normalizeGmailAddress(body?.email);
          if (!email) return json({ error: "Only Gmail addresses can be added" }, 400);
          if (isAdminEmail(email, env)) return json({ error: "That address is already an administrator" }, 409);
          return await grantViewerAccess(env, admin, email, ctx);
        }
        if (request.method === "DELETE") {
          let body;
          try { body = await request.json(); }
          catch { return json({ error: "Select a valid Gmail address" }, 400); }
          const email = normalizeGmailAddress(body?.email);
          if (!email) return json({ error: "Only Gmail addresses can be removed" }, 400);
          if (isAdminEmail(email, env)) return json({ error: "Administrator access is managed separately" }, 409);
          await env.DB.prepare("DELETE FROM allowed_viewers WHERE email = ?1").bind(email).run();
          return json({ ok: true });
        }
        return json({ error: "Method not allowed" }, 405);
      }

      if (url.pathname === "/api/access-request" && request.method === "POST") {
        if (!env.DB) throw new Error("D1 binding DB is not configured");
        let body;
        try { body = await request.json(); }
        catch { return json({ error: "Enter a valid Gmail address" }, 400); }
        const email = normalizeGmailAddress(body?.email);
        if (!email) return json({ error: "Only Gmail addresses can request access" }, 400);
        try {
          await env.DB.prepare(
            "INSERT INTO access_requests (email) VALUES (?1) ON CONFLICT(email) DO UPDATE SET requested_by = NULL, requested_at = excluded.requested_at, resolved_at = NULL"
          ).bind(email).run();
        } catch (error) {
          console.error("Could not store access request", error);
          return json({ error: "Could not save your request. Please try again." }, 503);
        }
        try { await sendAccessRequestEmail(env, request, email); }
        catch (error) { console.error("Could not send access-request email", error); }
        return json({ ok: true, email });
      }

      if (url.pathname === "/api/request-viewer" && request.method === "POST") {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ error: "Unauthorized" }, 401);
        if (!env.DB) throw new Error("D1 binding DB is not configured");
        let body;
        try { body = await request.json(); }
        catch { return json({ error: "Enter a valid Gmail address" }, 400); }
        const email = normalizeGmailAddress(body?.email);
        if (!email) return json({ error: "Only Gmail addresses can be requested" }, 400);
        if (isAdminEmail(email, env)) return json({ error: "That address is already an administrator" }, 409);
        const existingViewer = await env.DB.prepare(
          "SELECT email FROM allowed_viewers WHERE email = ?1"
        ).bind(email).first();
        if (existingViewer) return json({ error: "That Gmail address already has access" }, 409);
        try {
          await env.DB.prepare(
            "INSERT INTO access_requests (email, requested_by) VALUES (?1, ?2) ON CONFLICT(email) DO UPDATE SET requested_by = ?2, requested_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), resolved_at = NULL"
          ).bind(email, user.email).run();
        } catch (error) {
          console.error("Could not store viewer authorization request; applying migration 0008 may be required", error);
          return json({ error: "Access-request storage is not initialized" }, 503);
        }
        try { await sendAccessRequestEmail(env, request, user.email, email); }
        catch (error) { console.error("Could not send viewer authorization request email", error); }
        return json({ ok: true, email, requestedBy: user.email });
      }

      if (url.pathname === "/api/admin/access-request") {
        const admin = await requireAdmin(request, env);
        if (!admin) return json({ error: "Unauthorized" }, 401);
        if (!env.DB) throw new Error("D1 binding DB is not configured");
        let body;
        try { body = await request.json(); }
        catch { return json({ error: "Select a valid Gmail address" }, 400); }
        const email = normalizeGmailAddress(body?.email);
        if (!email) return json({ error: "Only Gmail addresses can be processed" }, 400);

        if (request.method === "POST") {
          if (isAdminEmail(email, env)) return json({ error: "That address is already an administrator" }, 409);
          return await grantViewerAccess(env, admin, email, ctx);
        }
        if (request.method === "DELETE") {
          await env.DB.prepare(
            "UPDATE access_requests SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE email = ?1"
          ).bind(email).run();
          return json({ ok: true, email });
        }
        return json({ error: "Method not allowed" }, 405);
      }

      if (url.pathname === "/api/photos" && request.method === "GET") {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ error: "Unauthorized" }, 401);
        if (!env.DB) throw new Error("D1 binding DB is not configured");
        let refreshFailed = false;
        if (url.searchParams.get("refresh") === "1") {
          try {
            const token = await getDriveAccessToken(env);
            await syncMediaMetadata(env, token);
          } catch (error) {
            refreshFailed = true;
            console.warn("Drive refresh used cached media metadata", error);
          }
        }

        const result = await readGalleryPage(env.DB, user.email, url.searchParams);
        if (!result) return json({ error: "Invalid gallery filter or page" }, 400);
        const { rows, summary, page } = result;
        return json({ photos: rows.map(publicCachedFile), summary, page, refreshFailed });
      }

      if (url.pathname === "/api/admin/media") {
        const admin = await requireAdmin(request, env);
        if (!admin) return json({ error: "Unauthorized" }, 401);
        if (!env.DB) throw new Error("D1 binding DB is not configured");

        if (request.method === "GET") {
          const active = await env.DB.prepare(
            "SELECT COUNT(*) AS count FROM media_metadata WHERE deleted_at IS NULL"
          ).first();
          const deleted = await env.DB.prepare(
            "SELECT COUNT(*) AS count FROM media_metadata WHERE deleted_at IS NOT NULL"
          ).first();
          return json({
            activeCount: Number(active?.count || 0),
            deletedCount: Number(deleted?.count || 0)
          });
        }
        if (request.method === "POST") {
          let body;
          try { body = await request.json(); } catch { body = {}; }
          if (body.action === "purge-deleted") {
            await env.DB.prepare("DELETE FROM media_metadata WHERE deleted_at IS NOT NULL").run();
            return json({ ok: true });
          }
          if (body.action === "refetch" || !body.action) {
            try {
              const token = await getDriveAccessToken(env);
              const count = await syncMediaMetadata(env, token);
              return json({ ok: true, activeCount: count });
            } catch (error) {
              console.warn("Admin Drive refetch used cached media metadata", error);
              return json({
                ok: false,
                cached: true,
                error: "Drive refresh is temporarily unavailable; cached media is still shown."
              }, 503);
            }
          }
          return json({ error: "Unknown media database action" }, 400);
        }
        return json({ error: "Method not allowed" }, 405);
      }

      const mediaMatch = url.pathname.match(/^\/api\/(media|thumbnail)\/([a-zA-Z0-9_-]+)$/);
      if (mediaMatch && (request.method === "GET" || (mediaMatch[1] === "media" && request.method === "HEAD"))) {
        return await serveMedia(
          request,
          env,
          mediaMatch[2],
          mediaMatch[1] === "thumbnail",
          url.searchParams.get("download") === "1"
        );
      }

      if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
      return json({ error: "Not found" }, 404);
    } catch (error) {
      console.error(error);
      return json({ error: "Server error. Check Worker logs and configuration." }, 500);
    }
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        if (_event.cron === "2-59/5 * * * *") await scanPendingDates(env);
        else await syncMediaMetadata(env, await getDriveAccessToken(env));
      } catch (error) {
        console.warn("Scheduled gallery update failed", error);
      }
    })());
  }
};
