import test from "node:test";
import assert from "node:assert/strict";
import { dwellTimer } from "../public/ui/thumbnails.js";
import { gridThumbnailVersion } from "../src/worker.js";

test("scrolling past a thumbnail never accumulates separate intervals", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let writes = 0;
  const visible = dwellTimer(() => writes++);
  visible(true);
  t.mock.timers.tick(2500);
  visible(false);
  t.mock.timers.tick(5000);
  visible(true, true);
  t.mock.timers.tick(2000);
  visible(true, false);
  t.mock.timers.tick(5000);
  visible(true);
  t.mock.timers.tick(2999);
  assert.equal(writes, 0);
  visible(true);
  t.mock.timers.tick(1);
  assert.equal(writes, 1);
});

test("only a matching account and version can reuse a genuine Drive grid preview", () => {
  const email = "family+album@example.org";
  const file = { modifiedTime: "123", thumbnailLink: "https://example.org/photo" };
  const request = new Request("https://gallery.test/api/thumbnail/photo?v=123", {
    headers: { "X-Gallery-Account": encodeURIComponent(email) }
  });
  assert.equal(gridThumbnailVersion(request, file, email), "123");
  assert.equal(gridThumbnailVersion(request, file, "other@example.org"), null);
  assert.equal(gridThumbnailVersion(request, { ...file, modifiedTime: "124" }, email), null);
  assert.equal(gridThumbnailVersion(request, { ...file, thumbnailLink: null }, email), null);
  const full = new Request(request.url + "&preview=full", { headers: request.headers });
  assert.equal(gridThumbnailVersion(full, file, email), null);
});
