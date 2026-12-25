import test from "node:test";
import assert from "node:assert/strict";
import { getMediaFileInGallery, isSafeMediaMimeType, mediaMetadataNeedsWrite } from "../src/worker.js";
import { readFileSync } from "node:fs";

function mockDriveFiles(context, files) {
  const requests = [];
  context.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    requests.push(url);
    const fileId = decodeURIComponent(url.pathname.split("/").pop());
    const file = files[fileId];
    return file
      ? Response.json(file)
      : new Response(null, { status: 404 });
  });
  return requests;
}

test("validates a media file through its parent folders without listing the gallery", async context => {
  const requests = mockDriveFiles(context, {
    media: {
      id: "media",
      name: "photo.jpg",
      mimeType: "image/jpeg",
      parents: ["nested"]
    },
    nested: {
      id: "nested",
      mimeType: "application/vnd.google-apps.folder",
      parents: ["gallery"]
    }
  });

  const file = await getMediaFileInGallery("token", "gallery", "media");

  assert.equal(file.name, "photo.jpg");
  assert.equal(requests.length, 2);
  assert.ok(requests.every(url => /\/files\/[^/]+$/.test(url.pathname)));
});

test("rejects trashed, non-media, and out-of-gallery files", async context => {
  mockDriveFiles(context, {
    trashed: {
      id: "trashed",
      mimeType: "image/jpeg",
      parents: ["gallery"],
      trashed: true
    },
    folder: {
      id: "folder",
      mimeType: "application/vnd.google-apps.folder",
      parents: ["gallery"]
    },
    outside: {
      id: "outside",
      mimeType: "video/mp4",
      parents: ["other"]
    },
    svg: {
      id: "svg",
      mimeType: "image/svg+xml",
      parents: ["gallery"]
    },
    other: {
      id: "other",
      mimeType: "application/vnd.google-apps.folder",
      parents: []
    }
  });

  assert.equal(await getMediaFileInGallery("token", "gallery", "trashed"), null);
  assert.equal(await getMediaFileInGallery("token", "gallery", "folder"), null);
  assert.equal(await getMediaFileInGallery("token", "gallery", "outside"), null);
  assert.equal(await getMediaFileInGallery("token", "gallery", "svg"), null);
});

test("rejects SVG media and accepts normal image and video MIME types", () => {
  assert.equal(isSafeMediaMimeType("image/svg+xml"), false);
  assert.equal(isSafeMediaMimeType("image/svg+xml; charset=utf-8"), false);
  assert.equal(isSafeMediaMimeType("image/jpeg"), true);
  assert.equal(isSafeMediaMimeType("image/heic"), true);
  assert.equal(isSafeMediaMimeType("image/heif"), true);
  assert.equal(isSafeMediaMimeType("video/mp4"), true);
  assert.equal(isSafeMediaMimeType("application/pdf"), false);
});

test("does not rewrite unchanged media metadata", () => {
  const item = {
    name: "photo.jpg",
    mimeType: "image/jpeg",
    sizeBytes: 1024,
    width: 600,
    height: 400,
    durationMillis: null,
    capturedAt: "2026-08-31T04:30:00.000Z",
    driveCreatedAt: "2026-08-31T05:30:00.000Z",
    modifiedTime: "2026-08-31T05:30:00.000Z",
    captureDateSource: "embedded",
    needsEmbeddedDate: false
  };
  const existing = {
    deleted_at: null,
    name: item.name,
    mime_type: item.mimeType,
    size_bytes: item.sizeBytes,
    width: item.width,
    height: item.height,
    duration_millis: item.durationMillis,
    captured_at: item.capturedAt,
    drive_created_at: item.driveCreatedAt,
    modified_time: item.modifiedTime,
    capture_date_source: item.captureDateSource,
    needs_embedded_date: 0,
    identity_key: "identity"
  };

  assert.equal(mediaMetadataNeedsWrite(existing, item, "identity"), false);

  assert.equal(mediaMetadataNeedsWrite(
    { ...existing, modified_time: "2026-12-24T10:00:00.000Z" },
    item,
    "identity"
  ), true);
});

test("every media card exposes preview and download actions", () => {
  const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(source, /<button class="hover-preview-button"/);
  assert.match(source, /<a class="card-download"/);
  assert.doesNotMatch(source, /\$\{isVideo \? `<button class="hover-preview-button"/);
});

test("preview controls are hidden on touch screens and tablets", () => {
  const source = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(source, /@media \(hover:none\), \(pointer:coarse\), \(max-width:1024px\) and \(pointer:coarse\)/);
  assert.match(source, /\.hover-preview-button,[\s\S]*\.hover-player-popup/);
  assert.match(source, /display:none !important;/);
});

test("media playback uses original sources without a quality selector", () => {
  const appSource = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const workerSource = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
  assert.doesNotMatch(appSource, /video-quality|qualityOptions|#video-quality|1080px|1080p/);
  assert.match(appSource, /<video src="\$\{original\}"/);
  assert.match(appSource, /preload="auto"/);
  assert.match(appSource, /preload = "auto"/);
  assert.match(workerSource, /responseContentType = isSafeMediaMimeType\(normalizedUpstreamType\)/);
  assert.match(workerSource, /"content-type": responseContentType/);
  assert.match(workerSource, /headers\.set\("accept-ranges", "bytes"\)/);
});

test("moments and non-authorization emails are removed", () => {
  const appSource = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const workerSource = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
  assert.doesNotMatch(appSource, /memory-stor|memory-slideshow|Memory lane|On this day|notification-preferences|media-alerts/);
  assert.doesNotMatch(workerSource, /sendWelcome|sendMediaAlert|deliverMediaAlerts|notification-preferences|pending_media_alerts|WELCOME_EMAILS_ENABLED/);
  assert.match(workerSource, /sendAccessRequestEmail/);
});

test("About UI is removed and media responses are not cached by the service worker", () => {
  const appSource = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const swSource = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  assert.doesNotMatch(appSource, /about-gallery|showAboutGallery|About Little Moments/);
  assert.match(swSource, /Never cache authorization-sensitive responses/);
  assert.match(swSource, /pathname\.startsWith\("\/api\/thumbnail\/"\)[\s\S]*fetch\(event\.request\)/);
  assert.match(swSource, /pathname\.startsWith\("\/api\/media\/"\)[\s\S]*fetch\(event\.request\)/);
});

test("repeated media requests reuse short-lived Drive metadata and recheck the gallery root", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const files = {
    clip: { id: "clip", mimeType: "video/mp4", parents: ["subfolder"] },
    subfolder: { id: "subfolder", mimeType: "application/vnd.google-apps.folder", parents: ["root"] }
  };
  const requests = mockDriveFiles(t, files);
  for (let i = 0; i < 5; i++) {
    assert.equal((await getMediaFileInGallery("media-token", "root", "clip")).id, "clip");
  }
  assert.equal(requests.length, 2);
  assert.equal(await getMediaFileInGallery("media-token", "another-root", "clip"), null);
  now += 300001;
  files.clip.trashed = true;
  assert.equal(await getMediaFileInGallery("media-token", "root", "clip"), null);
});
