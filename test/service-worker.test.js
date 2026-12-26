import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

test("only public shell files are cached, never sign-in URLs, API data or private media", async () => {
  const origin = "https://gallery.test";
  const listeners = {};
  const writes = [];
  const fetched = [];
  const sw = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  runInNewContext(sw, {
    URL,
    self: {location:{origin}, addEventListener(name, handler) { listeners[name] = handler; }},
    caches: {open: async () => ({put: key => writes.push(key)})},
    fetch: async req => {
      fetched.push(req.url);
      return new Response("test");
    }
  });
  for (const path of ["/auth/google", "/auth/callback?code=example", "/?email=example",
    "/api/photos", "/api/thumbnail/sample", "/api/media/sample", "/app.js?v=42"]) {
    const jobs = [];
    listeners.fetch({
      request:new Request(origin+path),
      waitUntil: job => jobs.push(job), respondWith: job => jobs.push(job)
    });
    await Promise.all(jobs);
  }
  assert.deepEqual(fetched, ["/api/thumbnail/sample", "/api/media/sample", "/app.js?v=42"].map(path => origin+path));
  assert.deepEqual(writes, ["/app.js"]);
});
