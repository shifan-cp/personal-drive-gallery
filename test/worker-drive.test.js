import test from "node:test";
import assert from "node:assert/strict";
import { listGalleryFiles, getMediaFileInGallery, isSafeMediaMimeType, mediaMetadataNeedsWrite } from "../src/worker.js";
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

test("only video cards offer Preview, while both media types open and download", () => {
  const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const visual = source.slice(source.indexOf('const isVideo = p.mimeType.startsWith("video/")'),
    source.indexOf('<button class="photo-details"'));
  const render = new Function("p", "escapeHtml", "mediaUrl", "index", "prioritize", "offlineView", "allowPreview = true", visual + "`;");
  for (const mimeType of ["image/jpeg", "image/heic", "video/mp4", "video/quicktime"]) {
    const card = render({ id: "sample", name: "sample", mimeType }, String, () => "/media", 0, true);
    assert.equal(card.includes("hover-preview-button"), mimeType.startsWith("video/"));
    assert.equal(card.includes("hover-player-popup"), mimeType.startsWith("video/"));
    assert.match(card, /<button class="photo" data-index="0" aria-label="Open sample"/);
    assert.match(card, /<a class="card-download"/);
    assert.match(card, /class="card-favorite"[^>]*aria-pressed="false"/);
    const saved = { id: "sample", name: "sample", mimeType, favorite: true };
    assert.match(render(saved, String, String, 0, true, false), /class="card-favorite"[^>]*aria-pressed="true"/);
    assert.doesNotMatch(render(saved, String, String, 0, true, false, false), /<video|hover-preview-button/);
    assert.doesNotMatch(render(saved, String, String, 0, true, true), /card-favorite/);
  }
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
  assert.match(appSource, /<img src="\$\{original\}"/);
  assert.doesNotMatch(appSource, /preparedVideos|compatiblePreview|preload\s*=\s*"auto"/);
  assert.match(workerSource, /private, no-store/);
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

test("refresh prepares nested video lookups and drops removed files", async t => {
  const folder = { id: "child", parents: ["root"], mimeType: "application/vnd.google-apps.folder" };
  const video = { id: "movie", parents: ["child"], mimeType: "video/mp4", size: "8400" };
  const pages = [[folder], [video], []];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async input => {
    calls++;
    const url = new URL(input);
    if (!url.pathname.endsWith("/files")) return new Response(null, { status: 404 });
    assert.match(url.searchParams.get("fields"), /parents/);
    return Response.json({ files: pages.shift() });
  });
  const env = { DRIVE_FOLDER_ID: "root" };
  await listGalleryFiles(env, "refresh-token");
  assert.deepEqual(await getMediaFileInGallery("refresh-token", "root", "movie"), video);
  assert.equal(calls, 2);
  assert.equal(await getMediaFileInGallery("refresh-token", "unrelated", "movie"), null);
  await listGalleryFiles(env, "refresh-token");
  assert.equal(await getMediaFileInGallery("refresh-token", "root", "movie"), null);
  assert.equal(calls, 5);
});

test("large previews resize the Drive link without changing its token", async () => {
  const { largePreviewLink } = await import("../src/worker.js");
  const base = "https://lh3.googleusercontent.com/drive-storage/abc";
  for (const suffix of ["=s220", "=w220-h160", ""]) {
    assert.equal(largePreviewLink(base + suffix, false, true), base + "=s1280");
    assert.equal(largePreviewLink(base + suffix, true), base + "=s0");
    assert.equal(largePreviewLink(base + suffix + "?key=abc"), base + "=s2560?key=abc");
  }
});

test("failed HEIC originals try a large preview before the grid image and leave video playback alone", () => {
  const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const watch = new Function(source.slice(source.indexOf("function mediaUrl("), source.indexOf("function dateFilterMarkup(")) +
    source.slice(source.indexOf("function watchOriginal("), source.indexOf("function viewerMedia(")) + "return watchOriginal;")();
  const item = { id: "photo", name: "IMG_9512.HEIC", modifiedTime: "123" };
  const frame = { classList: new Set() };
  const image = Object.assign(new EventTarget(), { tagName: "IMG", classList: new Set(), src: "/api/media/photo" });
  const stop = watch(frame, image, item);
  assert.equal(image.src, "/api/media/photo");
  image.dispatchEvent(new Event("error"));
  assert.equal(image.src, "/api/thumbnail/photo?v=123&preview=full");
  image.dispatchEvent(new Event("error"));
  assert.equal(image.src, "/api/thumbnail/photo?v=123");
  assert.equal(frame.classList.size, 0);
  image.dispatchEvent(new Event("error"));
  assert.ok(frame.classList.has("media-unavailable"));
  stop();
  const video = Object.assign(new EventTarget(), { tagName: "VIDEO", error: true });
  watch(frame, video, item)();
  assert.equal(video.src, undefined);
  let fallbackCalls = 0;
  const movie = Object.assign(new EventTarget(), { tagName: "VIDEO", videoWidth: 0 });
  const stopMovie = watch(frame, movie, { name: "clip.MOV" }, () => fallbackCalls++);
  movie.dispatchEvent(new Event("loadedmetadata"));
  assert.equal(fallbackCalls, 1);
  stopMovie();
  movie.dispatchEvent(new Event("error"));
  assert.equal(fallbackCalls, 1);
});

test("a blocked start offers a fresh play gesture and closes cleanly", async () => {
  const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const startVideo = new Function("document",
    source.slice(source.indexOf("function startVideo("), source.indexOf("function showGalleryToast(")) +
    "return startVideo;")({ createElement: () => new EventTarget() });
  let button;
  const frame = { appendChild: el => { button = el; } };
  const controller = new AbortController();
  const video = new EventTarget();
  let attempts = 0;
  video.paused = true;
  video.play = async () => {
    attempts++;
    if (attempts === 1) throw new DOMException("Blocked", "NotAllowedError");
    video.paused = false;
    video.dispatchEvent(new Event("playing"));
  };
  startVideo(frame, video, controller.signal, () => assert.fail("No codec fallback for autoplay restrictions"));
  assert.equal(attempts, 1, "start in the original tap");
  await Promise.resolve();
  assert.equal(button.hidden, false);
  button.dispatchEvent(new Event("click"));
  assert.equal(attempts, 2);
  assert.equal(button.hidden, true);
  controller.abort();
  button.dispatchEvent(new Event("click"));
  assert.equal(attempts, 2);
});

test("sync restores unchanged media and keeps the last complete gallery after a partial scan", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const { applyGalleryMigrations, localD1 } = await import("../test-support/gallery-db.js");
  const { syncMediaMetadata } = await import("../src/worker.js");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  applyGalleryMigrations(db);
  const env = { DRIVE_FOLDER_ID: "root", DB: localD1(db) };
  const photo = { id:"image", name:"image.jpg", mimeType:"image/jpeg", parents:["root"], size:"150" };
  let page = { files: [photo] };
  t.mock.method(globalThis, "fetch", async () => Response.json(page));
  const sync = () => syncMediaMetadata(env, "sync-test");
  const active = () => db.prepare("SELECT count(*) AS n FROM media_metadata WHERE deleted_at IS NULL").get().n;
  await sync();
  assert.equal(active(), 1);
  page = { files: [] };
  await sync();
  assert.equal(active(), 0);
  page = { files: [photo] };
  await sync();
  assert.equal(active(), 1);
  for (page of [{ files: [], incompleteSearch: true }, {}]) {
    await assert.rejects(sync, /Incomplete Drive/);
    assert.equal(active(), 1);
  }
});
