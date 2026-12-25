import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const code = source.slice(source.indexOf("function releaseMedia("), source.indexOf("function renderTimelineContent("))
  + source.slice(source.indexOf("function viewerMedia("), source.indexOf("async function saveMediaAlerts("));

function makeSlide(video) {
  const media = new EventTarget();
  const timers = new Map();
  const placeholder = new EventTarget();
  placeholder.remove = () => { placeholder.removed = true; };
  Object.assign(media, {
    tagName: video ? "VIDEO" : "IMG", paused: true,
    pause() { this.paused = true; },
    removeAttribute(key) { delete this[key]; },
    load() { this.stopped = true; },
    src: "original"
  });
  const buttons = {};
  const layer = {
    remove() {},
    querySelector(selector) {
      if (selector === ".memory-slideshow-media") return layer;
      if (selector === "img,video") return media;
      if (selector === ".viewer-placeholder") return video ? null : placeholder;
      return {addEventListener(event, handler) { buttons[selector] = handler; }};
    }
  };
  const context = {
    document: {createElement: () => layer, body: {appendChild() {}}},
    mediaUrl: (_, thumb) => thumb ? "thumb" : "original",
    escapeHtml: x => x, closeActivePreview: null, AbortController,
    clearTimeout: key => timers.delete(key),
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; }
  };
  runInNewContext(code, context);
  const item = {name:"sample",mimeType:video ? "video/mp4" : "image/jpeg"};
  context.startMemorySlideshow([item, item]);
  return {media, layer, timers, placeholder, buttons};
}

test("Moments waits for the image to load before counting five seconds", () => {
  const {media, layer, timers, placeholder, buttons} = makeSlide(false);
  assert.match(layer.innerHTML, /viewer-placeholder/);
  assert.equal(timers.size, 0);
  media.dispatchEvent(new Event("load"));
  assert.equal(placeholder.removed, true);
  assert.deepEqual([...timers.values()], [5000]);
  buttons[".next"]();
  assert.equal(timers.size, 0);
  assert.equal(media.src, undefined);
});

test("Moments waits for playback and releases the video when closed", () => {
  const {media, layer, timers, buttons} = makeSlide(true);
  assert.match(layer.innerHTML, /poster="thumb"/);
  media.dispatchEvent(new Event("loadedmetadata"));
  assert.equal(timers.size, 0);
  media.dispatchEvent(new Event("playing"));
  assert.deepEqual([...timers.values()], [5000]);
  buttons[".memory-slideshow-close"]();
  assert.equal(timers.size, 0);
  assert.equal(media.stopped, true);
  assert.equal(media.src, undefined);
});
