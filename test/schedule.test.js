import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const midnight = Date.parse("2026-01-02T00:00:00+05:30");
const period = 7200000;

test("the sole Cloudflare cron matches all even IST hours", () => {
  const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const crons = JSON.parse(config.match(/"crons"\s*:\s*(\[[^\]]+\])/)[1]);
  assert.deepEqual(crons, ["30 */2 * * *"]);
  for (let i = 0; i < 12; i++) {
    const utc = new Date(midnight + i * period);
    assert.equal(utc.getUTCMinutes(), 30);
    assert.equal(utc.getUTCHours() % 2, 0);
  }
});

test("browser cache refresh follows the clock after manual refresh and hidden tabs", () => {
  const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const constants = source.match(/^const (SYNC_PERIOD_MS|IST_OFFSET_MS|SYNC_GRACE_MS) = .*$/gm);
  const scheduling = source.slice(source.indexOf("function latestGalleryRefresh("));
  let now = midnight - 123456;
  let timer, visibility;
  const reads = [];
  const context = {
    galleryUser: {}, lastGalleryLoadAt: now,
    Date: { now: () => now },
    document: { visibilityState: "visible", addEventListener(event, fn) {
      if (event === "visibilitychange") visibility = fn;
    }},
    setTimeout(fn, delay) { timer = {fn, time: now + delay}; },
    loadGallery() { reads.push(now); context.lastGalleryLoadAt = now; }
  };
  runInNewContext(constants.join("\n") + "\n" + scheduling, context);
  for (let i = 0; i < 12; i++) {
    assert.equal(timer.time, midnight + i * period + 60000);
    now = timer.time;
    context.lastGalleryLoadAt = now - 30000;
    timer.fn();
    assert.equal(reads.length, i + 1);
  }
  context.document.visibilityState = "hidden";
  now = timer.time;
  timer.fn();
  assert.equal(reads.length, 12);
  context.document.visibilityState = "visible";
  visibility();
  visibility();
  assert.equal(reads.length, 13);
  assert.equal(timer.time, now + period);
});
