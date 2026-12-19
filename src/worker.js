import {
  parseDriveDate,
  readImageCaptureDate,
  readVideoCaptureDate
} from "./media-dates.js";
import {
  normalizeGmailAddress,
  parseAdminEmails,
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
    const payload = JSON.parse(atob(padded));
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
async function getDriveAccessToken(env) {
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

async function driveListPage(token, query, pageToken) {
  const params = new URLSearchParams({
    q: query,
    pageSize: "1000",
    fields: "nextPageToken,files(id,name,mimeType,createdTime,modifiedTime,size,thumbnailLink,imageMediaMetadata(time,width,height),videoMediaMetadata(durationMillis,width,height))"
  });
  if (pageToken) params.set("pageToken", pageToken);
  const response = await fetch(`https://www.googleapis.com/drive/v3/files?${params}`, {
    headers: { authorization: `Bearer ${token}` }
  });
  if (!response.ok) throw new Error(`Drive list failed (${response.status})`);
  return response.json();
}
async function driveFileMetadata(token, fileId) {
  const params = new URLSearchParams({ fields: "id,name,mimeType,parents,trashed,thumbnailLink" });
  const response = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${params}`,
    { headers: { authorization: `Bearer ${token}` } }
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Drive metadata lookup failed (${response.status})`);
  return response.json();
}
export async function getMediaFileInGallery(token, folderId, fileId) {
  if (!folderId) throw new Error("DRIVE_FOLDER_ID is not configured");
  const file = await driveFileMetadata(token, fileId);
  if (
    !file ||
    file.trashed ||
    !(file.mimeType?.startsWith("image/") || file.mimeType?.startsWith("video/"))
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
async function listGalleryFiles(env, token) {
  const folderId = env.DRIVE_FOLDER_ID;
  if (!folderId) throw new Error("DRIVE_FOLDER_ID is not configured");
  const queue = [folderId];
  const seenFolders = new Set();
  const output = [];
  while (queue.length && seenFolders.size < 500) {
    const folder = queue.shift();
    if (seenFolders.has(folder)) continue;
    seenFolders.add(folder);
    let pageToken;
    do {
      const data = await driveListPage(token, `'${folder.replaceAll("'", "\\'")}' in parents and trashed = false`, pageToken);
      for (const file of (data.files || [])) {
        if (file.mimeType === "application/vnd.google-apps.folder") queue.push(file.id);
        else if (file.mimeType?.startsWith("image/") || file.mimeType?.startsWith("video/")) output.push(file);
      }
      pageToken = data.nextPageToken;
    } while (pageToken);
  }
  return output;
}
export function captureDate(file) {
  return parseDriveDate(file.imageMediaMetadata?.time) || parseDriveDate(file.createdTime);
}
function publicFile(file) {
  const driveCaptureDate = parseDriveDate(file.imageMediaMetadata?.time);
  const driveCreatedDate = parseDriveDate(file.createdTime);
  const needsEmbeddedDate = file.mimeType.startsWith("video/") || !driveCaptureDate;
  const capturedAt = driveCaptureDate || driveCreatedDate;
  return {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    capturedAt,
    driveCreatedAt: driveCreatedDate,
    modifiedTime: file.modifiedTime || "",
    sizeBytes: file.size || null,
    needsEmbeddedDate,
    captureDateSource: driveCaptureDate ? "drive-capture" : driveCreatedDate ? "drive-created" : "unknown",
    width: file.imageMediaMetadata?.width || file.videoMediaMetadata?.width || null,
    height: file.imageMediaMetadata?.height || file.videoMediaMetadata?.height || null,
    durationMillis: file.videoMediaMetadata?.durationMillis || null
  };
}
function publicCachedFile(row) {
  return {
    id: row.file_id,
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
async function mediaIdentityKey(item) {
  const identity = {
    name: item.name || "",
    mimeType: item.mimeType || item.mime_type || "",
    sizeBytes: item.sizeBytes ?? item.size_bytes ?? null,
    width: item.width ?? item.width ?? null,
    height: item.height ?? item.height ?? null,
    durationMillis: item.durationMillis ?? item.duration_millis ?? null
  };
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(JSON.stringify(identity))
  );
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
async function syncMediaMetadata(env, token) {
  if (!env.DB) throw new Error("D1 binding DB is not configured");
  const files = await listGalleryFiles(env, token);
  const presentIds = new Set(files.map(file => file.id));
  const deleted = await env.DB.prepare(
    "SELECT * FROM media_metadata WHERE deleted_at IS NOT NULL"
  ).all();
  const deletedByIdentity = new Map();
  const deletedKeyUpdates = [];
  for (const row of deleted.results || []) {
    const item = publicCachedFile(row);
    let key = row.identity_key;
    if (!key) key = await mediaIdentityKey(item);
    deletedByIdentity.set(key, row.file_id);
    if (!row.identity_key) {
      deletedKeyUpdates.push(env.DB.prepare(
        "UPDATE media_metadata SET identity_key = ?2 WHERE file_id = ?1"
      ).bind(row.file_id, key));
    }
  }
  for (let index = 0; index < deletedKeyUpdates.length; index += 100) {
    await env.DB.batch(deletedKeyUpdates.slice(index, index + 100));
  }

  const writeStatements = [];
  const likeMigrationStatements = [];
  for (const file of files) {
    const item = publicFile(file);
    const identityKey = await mediaIdentityKey(item);
    const oldFileId = deletedByIdentity.get(identityKey);
    if (oldFileId && oldFileId !== item.id) {
      likeMigrationStatements.push(env.DB.prepare(`
        INSERT INTO media_likes (file_id, user_id, is_admin, created_at)
        SELECT ?2, user_id, is_admin, created_at
        FROM media_likes
        WHERE file_id = ?1
        ON CONFLICT(file_id, user_id) DO NOTHING
      `).bind(oldFileId, item.id));
      likeMigrationStatements.push(env.DB.prepare(
        "DELETE FROM media_likes WHERE file_id = ?1"
      ).bind(oldFileId));
    }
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
    `).bind(
      item.id, item.name, item.mimeType, item.sizeBytes, item.width, item.height,
      item.durationMillis, item.capturedAt, item.driveCreatedAt, item.modifiedTime,
      item.captureDateSource, item.needsEmbeddedDate ? 1 : 0, identityKey
    ));
  }

  for (let index = 0; index < likeMigrationStatements.length; index += 100) {
    await env.DB.batch(likeMigrationStatements.slice(index, index + 100));
  }
  for (let index = 0; index < writeStatements.length; index += 100) {
    await env.DB.batch(writeStatements.slice(index, index + 100));
  }

  const staleStatements = [];
  let staleOffset = 0;
  while (true) {
    const stale = await env.DB.prepare(
      "SELECT file_id FROM media_metadata WHERE deleted_at IS NULL LIMIT 1000 OFFSET ?1"
    ).bind(staleOffset).all();
    const rows = stale.results || [];
    for (const row of rows) {
      if (!presentIds.has(row.file_id)) {
        staleStatements.push(env.DB.prepare(
          "UPDATE media_metadata SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE file_id = ?1"
        ).bind(row.file_id));
      }
    }
    if (rows.length < 1000) break;
    staleOffset += rows.length;
  }
  for (let index = 0; index < staleStatements.length; index += 100) {
    await env.DB.batch(staleStatements.slice(index, index + 100));
  }
  return files.length;
}
async function createMediaDateBatches(files, secret) {
  const pending = files.filter(file => {
    const hasDriveCaptureDate = Boolean(parseDriveDate(file.imageMediaMetadata?.time));
    return file.mimeType.startsWith("video/") || !hasDriveCaptureDate;
  });
  const batches = [];
  for (let index = 0; index < pending.length; index += MEDIA_DATE_BATCH_SIZE) {
    const batchFiles = pending.slice(index, index + MEDIA_DATE_BATCH_SIZE).map(file => ({
      id: file.id,
      mimeType: file.mimeType,
      size: Number(file.size) || 0,
      modifiedTime: file.modifiedTime || ""
    }));
    const token = await signSession({
      sub: "media-date-batch",
      files: batchFiles,
      exp: Math.floor(Date.now() / 1000) + 60 * 30
    }, secret);
    batches.push({ ids: batchFiles.map(file => file.id), token });
  }
  return batches;
}
async function createCachedMediaDateBatches(files, secret) {
  const pending = files.filter(file => file.needsEmbeddedDate);
  const batches = [];
  for (let index = 0; index < pending.length; index += MEDIA_DATE_BATCH_SIZE) {
    const batchFiles = pending.slice(index, index + MEDIA_DATE_BATCH_SIZE).map(file => ({
      id: file.id,
      mimeType: file.mimeType,
      size: Number(file.sizeBytes) || 0,
      modifiedTime: file.modifiedTime || ""
    }));
    const token = await signSession({
      sub: "media-date-batch",
      files: batchFiles,
      exp: Math.floor(Date.now() / 1000) + 60 * 30
    }, secret);
    batches.push({ ids: batchFiles.map(file => file.id), token });
  }
  return batches;
}
async function readActiveMediaMetadata(env) {
  const output = [];
  let offset = 0;
  while (true) {
    const page = await env.DB.prepare(
      "SELECT * FROM media_metadata WHERE deleted_at IS NULL ORDER BY captured_at DESC LIMIT 1000 OFFSET ?1"
    ).bind(offset).all();
    const rows = page.results || [];
    output.push(...rows);
    if (rows.length < 1000) break;
    offset += rows.length;
  }
  return output;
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
async function resolveEmbeddedDate(file, token) {
  const cacheKey = `${file.id}:${file.modifiedTime}`;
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
function loginRedirect(request, error, cookies = []) {
  const url = new URL("/", request.url);
  if (error) url.searchParams.set("error", error);
  return redirectResponse(`${url.pathname}${url.search}`, cookies);
}
function randomUrlToken() {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}
async function beginGoogleSignIn(request, env) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.SESSION_SECRET) {
    return loginRedirect(request, "auth-not-configured");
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
    scope: "openid email",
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
    if (!allowed) return loginRedirect(request, "not-authorized", [clearStateCookie, clearSessionCookie]);
  }
  const session = await signSession({
    sub: "gallery",
    googleSub: identity.sub,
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
  const userId = typeof payload.googleSub === "string" && payload.googleSub
    ? payload.googleSub
    : email;
  if (parseAdminEmails(env.ADMIN_EMAILS).has(email)) return { email, userId, isAdmin: true };
  if (!env.DB) throw new Error("D1 binding DB is not configured");
  const allowed = await env.DB.prepare(
    "SELECT email FROM allowed_viewers WHERE email = ?1"
  ).bind(email).first();
  return allowed ? { email, userId, isAdmin: false } : null;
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
async function serveMedia(request, env, fileId, thumbnail = false, download = false) {
  const authenticated = await getAuthenticatedUser(request, env);
  if (!authenticated) return json({ error: "Unauthorized" }, 401, { "www-authenticate": "Session" });

  const token = await getDriveAccessToken(env);
  const file = await getMediaFileInGallery(token, env.DRIVE_FOLDER_ID, fileId);
  if (!file) return json({ error: "Not found" }, 404);

  let upstream;
  if (thumbnail) {
    if (!file.thumbnailLink) {
      // Fallback to the original file if Google has no thumbnail.
      upstream = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
        headers: { authorization: `Bearer ${token}` }
      });
    } else {
      upstream = await fetch(file.thumbnailLink, { headers: { authorization: `Bearer ${token}` } });
    }
  } else {
    const headers = {};
    const range = request.headers.get("Range");
    if (range) headers.Range = range;
    upstream = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
      headers: { authorization: `Bearer ${token}`, ...headers }
    });
  }
  if (!upstream.ok && upstream.status !== 206) return json({ error: "Unable to fetch media" }, 502);
  const headers = new Headers({
    "cache-control": thumbnail ? "private, max-age=3600" : "private, no-store",
    "x-content-type-options": "nosniff",
    "content-type": upstream.headers.get("content-type") || file.mimeType
  });
  for (const name of ["content-length", "content-range", "accept-ranges"]) {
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

      if (url.pathname === "/api/me" && request.method === "GET") {
        const user = await getAuthenticatedUser(request, env);
        return json({
          authenticated: Boolean(user),
          email: user?.email || null,
          isAdmin: Boolean(user?.isAdmin)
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
          return json({ admins: [...parseAdminEmails(env.ADMIN_EMAILS)], viewers: result.results || [] });
        }
        if (request.method === "POST") {
          let body;
          try { body = await request.json(); }
          catch { return json({ error: "Enter a valid Gmail address" }, 400); }
          const email = normalizeGmailAddress(body?.email);
          if (!email) return json({ error: "Only Gmail addresses can be added" }, 400);
          if (isAdminEmail(email, env)) return json({ error: "That address is already an administrator" }, 409);
          await env.DB.prepare(
            "INSERT INTO allowed_viewers (email, added_by) VALUES (?1, ?2) ON CONFLICT(email) DO NOTHING"
          ).bind(email, admin.email).run();
          return json({ ok: true, email });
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

      if (url.pathname === "/api/media-dates" && request.method === "POST") {
        if (!(await getAuthenticatedUser(request, env))) return json({ error: "Unauthorized" }, 401);
        let body;
        try { body = await request.json(); }
        catch { return json({ error: "Invalid media date batch" }, 400); }
        if (!body || typeof body !== "object" || !Array.isArray(body.ids) ||
            body.ids.length === 0 || body.ids.length > MEDIA_DATE_BATCH_SIZE ||
            body.ids.some(id => typeof id !== "string") || new Set(body.ids).size !== body.ids.length) {
          return json({ error: "Invalid media date batch" }, 400);
        }
        const payload = await verifySignedPayload(body.token, env.SESSION_SECRET);
        if (payload?.sub !== "media-date-batch" || !Array.isArray(payload.files)) {
          return json({ error: "Invalid or expired media date batch" }, 403);
        }
        const filesById = new Map(payload.files.map(file => [file.id, file]));
        const files = body.ids.map(id => filesById.get(id));
        if (files.some(file => !file)) return json({ error: "Media date batch contains an unauthorized file" }, 403);
        const driveToken = await getDriveAccessToken(env);
        const dates = await Promise.all(files.map(async file => ({
          id: file.id,
          capturedAt: await resolveEmbeddedDate(file, driveToken)
        })));
        if (env.DB) {
          for (const item of dates) {
            await env.DB.prepare(`
              UPDATE media_metadata
              SET captured_at = ?2,
                  capture_date_source = CASE WHEN ?2 IS NULL THEN 'drive-created' ELSE 'embedded' END,
                  needs_embedded_date = 0,
                  synced_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              WHERE file_id = ?1
            `).bind(item.id, item.capturedAt).run();
          }
        }
        return json({ dates });
      }

      if (url.pathname === "/api/photos" && request.method === "GET") {
        if (!(await getAuthenticatedUser(request, env))) return json({ error: "Unauthorized" }, 401);
        if (!env.DB) throw new Error("D1 binding DB is not configured");

        let photos = (await readActiveMediaMetadata(env)).map(publicCachedFile);
        const syncState = await env.DB.prepare(
          "SELECT MIN(synced_at) AS oldestSyncedAt FROM media_metadata WHERE deleted_at IS NULL"
        ).first();
        const oldestSync = syncState?.oldestSyncedAt
          ? Date.parse(syncState.oldestSyncedAt)
          : 0;
        const shouldSync = !photos.length ||
          !oldestSync ||
          Date.now() - oldestSync >= 5 * 60 * 1000;

        if (url.searchParams.get("refresh") === "1") {
          const token = await getDriveAccessToken(env);
          await syncMediaMetadata(env, token);
          photos = (await readActiveMediaMetadata(env)).map(publicCachedFile);
        } else if (shouldSync) {
          ctx?.waitUntil((async () => {
            const token = await getDriveAccessToken(env);
            await syncMediaMetadata(env, token);
          })());
        }

        photos = photos.sort((a, b) => {
          const aDate = a.captureDateSource === "drive-capture"
            ? a.capturedAt || a.modifiedTime || a.driveCreatedAt
            : a.modifiedTime || a.driveCreatedAt || a.capturedAt;
          const bDate = b.captureDateSource === "drive-capture"
            ? b.capturedAt || b.modifiedTime || b.driveCreatedAt
            : b.modifiedTime || b.driveCreatedAt || b.capturedAt;
          if (!aDate) return bDate ? 1 : a.name.localeCompare(b.name);
          if (!bDate) return -1;
          return Date.parse(bDate) - Date.parse(aDate) || a.name.localeCompare(b.name);
        });
        const dateBatches = await createCachedMediaDateBatches(photos, env.SESSION_SECRET);
        return json({ photos, dateBatches });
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
            await env.DB.prepare(
              "DELETE FROM media_likes WHERE file_id IN (SELECT file_id FROM media_metadata WHERE deleted_at IS NOT NULL)"
            ).run();
            await env.DB.prepare("DELETE FROM media_metadata WHERE deleted_at IS NOT NULL").run();
            return json({ ok: true });
          }
          if (body.action === "refetch" || !body.action) {
            const token = await getDriveAccessToken(env);
            const count = await syncMediaMetadata(env, token);
            return json({ ok: true, activeCount: count });
          }
          return json({ error: "Unknown media database action" }, 400);
        }
        return json({ error: "Method not allowed" }, 405);
      }

      if (url.pathname === "/api/likes" && request.method === "GET") {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ error: "Unauthorized" }, 401);
        if (!env.DB) throw new Error("D1 binding DB is not configured");
        const result = await env.DB.prepare(`
          SELECT
            file_id AS fileId,
            COUNT(*) AS likeCount,
            MAX(CASE WHEN user_id = ?1 THEN 1 ELSE 0 END) AS likedByMe
          FROM media_likes
          GROUP BY file_id
        `).bind(user.userId).all();
        return json({
          likes: (result.results || []).map(like => ({
            fileId: like.fileId,
            likeCount: Number(like.likeCount),
            likedByMe: Boolean(like.likedByMe)
          }))
        });
      }

      const likeMatch = url.pathname.match(/^\/api\/likes\/([a-zA-Z0-9_-]{1,256})$/);
      if (likeMatch) {
        const user = await getAuthenticatedUser(request, env);
        if (!user) return json({ error: "Unauthorized" }, 401);
        if (!env.DB) throw new Error("D1 binding DB is not configured");
        const fileId = likeMatch[1];
        if (request.method === "PUT") {
          await env.DB.prepare(`
            INSERT INTO media_likes (file_id, user_id, is_admin)
            VALUES (?1, ?2, ?3)
            ON CONFLICT (file_id, user_id) DO UPDATE SET is_admin = excluded.is_admin
          `).bind(fileId, user.userId, 0).run();
        } else if (request.method === "DELETE") {
          await env.DB.prepare(
            "DELETE FROM media_likes WHERE file_id = ?1 AND user_id = ?2"
          ).bind(fileId, user.userId).run();
        } else {
          return json({ error: "Method not allowed" }, 405);
        }

        const like = await env.DB.prepare(`
          SELECT
            COUNT(*) AS likeCount,
            MAX(CASE WHEN user_id = ?2 THEN 1 ELSE 0 END) AS likedByMe
          FROM media_likes
          WHERE file_id = ?1
        `).bind(fileId, user.userId).first();
        return json({
          fileId,
          likeCount: Number(like?.likeCount || 0),
          likedByMe: Boolean(like?.likedByMe)
        });
      }

      const mediaMatch = url.pathname.match(/^\/api\/(media|thumbnail)\/([a-zA-Z0-9_-]+)$/);
      if (mediaMatch && request.method === "GET") {
        return serveMedia(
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
      const token = await getDriveAccessToken(env);
      await syncMediaMetadata(env, token);
    })());
  }
};
