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

test("offline installation includes all startup modules and existing shell assets", async () => {
  const root = new URL("../public/", import.meta.url);
  const read = path => readFileSync(new URL(path.slice(1), root), "utf8");
  let install;
  const shell = new Set();
  runInNewContext(read("/sw.js"), {
    self: {
      addEventListener(name, handler) { if (name === "install") install = handler; },
      skipWaiting() {}
    },
    caches: { open: async () => ({ addAll(paths) {
      for (const path of paths) {
        read(path === "/" ? "/index.html" : path);
        shell.add(path);
      }
    } }) }
  });
  let ready;
  install({ waitUntil(job) { ready = job; } });
  await ready;

  const modules = new Set();
  for (const [, src] of read("/index.html").matchAll(/<script[^>]+src="([^"]+)"/g)) {
    modules.add(src.split("?")[0]);
  }
  assert.ok(modules.size);
  for (const path of modules) {
    assert.ok(shell.has(path), path + " missing from offline cache");
    for (const [, specifier] of read(path).matchAll(/from\s+["'](\.[^"']+\.js)["']/g)) {
      modules.add(new URL(specifier, "https://gallery.test" + path).pathname);
    }
  }
});
