import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

function browser(userAgent) {
  const events = {};
  const help = {
    querySelector: () => help,
    showModal() { this.open = true; },
    close() { this.open = false; }
  };
  const document = {
    addEventListener(name, fn) { events[name] = fn; },
    querySelector: () => help,
    documentElement: { classList: new Set() }
  };
  runInNewContext(readFileSync(new URL("../public/install.js", import.meta.url), "utf8"),
    { document, window: document, navigator: { userAgent } });
  return { events, help, window:document, click: () => events.click({ target: { closest: () => true } }) };
}

test("install help follows the browser when no prompt is available", async () => {
  for (const [ua, expected] of [["Android Firefox/130", /Firefox’s/], ["iPhone", /Share/],
    ["Android Chrome/130", /browser menu/], ["Linux Firefox/130", /bookmark/]]) {
    const { click, help } = browser(ua);
    await click();
    assert.ok(help.open);
    assert.match(help.textContent, expected);
  }
});

test("a native offer is used only once and a failed prompt shows help", async () => {
  const { click, events, help } = browser("Android");
  let calls = 0;
  events.beforeinstallprompt({ preventDefault() {}, prompt() { calls++; } });
  await click();
  assert.equal(calls, 1);
  assert.ok(!help.open);
  await click();
  assert.equal(calls, 1);
  assert.ok(help.open);
  help.close();
  events.beforeinstallprompt({ preventDefault() {}, async prompt() { throw Error(); } });
  await click();
  assert.ok(help.open);
  events.appinstalled();
  assert.ok(!help.open);
});

test("install instructions remain readable without a native dialog", async () => {
  const { click, help, window } = browser("iPhone");
  let instructions;
  window.alert = text => { instructions = text; };
  help.showModal = undefined;
  await click();
  assert.match(instructions, /Add to Home Screen/);
});
