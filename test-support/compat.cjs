const assert = require("node:assert/strict");
const engines = require("playwright-core");

async function exercise(browser, name, origin, mobile) {
  const context = await browser.newContext({
    viewport: mobile ? {width:320,height:640} : {width:1366,height:768},
    hasTouch:mobile, isMobile:mobile && name !== "firefox"
  });
  try {
    await context.addInitScript(low => {
      Object.defineProperty(navigator, "hardwareConcurrency", { value:low ? 2 : 8 });
      Object.defineProperty(navigator, "deviceMemory", { value:low ? 2 : 8 });
    }, mobile);
    if (mobile) await context.addInitScript(() => {
      Object.defineProperty(navigator, "standalone", {value:true});
      // Exercise older WebKit fallbacks even on current builds.
      Object.defineProperty(crypto, "randomUUID", {value:undefined});
      Object.defineProperty(AbortSignal.prototype, "throwIfAborted", {value:undefined});
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    page.setDefaultTimeout(10000);
    await page.goto(origin);
    await page.waitForSelector(".photo-card");
    const fits = async () => {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 1, "horizontal overflow: " + overflow);
    };
    await fits();
    assert.equal(await page.getAttribute("html","data-performance"), mobile ? "lite" : "full");
    if (mobile) assert.equal(await page.locator(".hover-video-preview").count(),0);
    await page.click("#gallery-menu");
    await page.selectOption('[data-setting="theme"]',"dark");
    assert.equal(await page.getAttribute("html","data-theme"),"dark");
    await fits();
    await page.reload();
    await page.waitForSelector(".photo-card");
    assert.equal(await page.getAttribute("html","data-theme"),"dark");
    await page.click("#gallery-menu");
    await page.selectOption('[data-setting="theme"]',"light");
    assert.equal(await page.getAttribute("html","data-theme"),"light");
    await page.selectOption('[data-setting="theme"]',"system");
    await page.emulateMedia({ colorScheme:"dark" });
    await page.waitForSelector('html[data-theme="dark"]');
    await page.click("#gallery-menu");
    const checkDownloads = async () => {
      const links = page.locator(".card-download");
      assert.equal(await links.count(), 3);
      assert.ok(await links.evaluateAll(items => items.every(link => {
        const box = link.getBoundingClientRect();
        const favorite = link.parentElement.querySelector(".card-favorite").getBoundingClientRect();
        return box.width > 0 && box.left > favorite.right && getComputedStyle(link).opacity === "1" &&
          getComputedStyle(link).pointerEvents !== "none" && link.href.includes("download=1");
      })));
    };
    await checkDownloads();
    await page.click("#toggle-details");
    await checkDownloads();
    assert.ok(await page.locator(".photo-details").first().isVisible());
    await page.click("#toggle-details");
    assert.equal(await page.locator(".photo-details").first().isVisible(),false);
    for (const period of ["2025","2025-05",""]) {
      const query = page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.pathname === "/api/photos" && (url.searchParams.get("date") || "") === period;
      });
      await page.selectOption("#album-date", period);
      assert.equal(new URL((await query).url()).searchParams.get("limit"),mobile ? "48" : "160");
      await page.waitForSelector('#gallery-content[aria-busy]', {state:"detached"});
      await fits();
    }
    if (!mobile) {
      await page.click("#gallery-menu");
      await page.click("[data-install]");
      await page.waitForSelector("#install-help[open]");
      await page.click("#install-help button");
      assert.equal(await page.locator("#gallery-menu").getAttribute("aria-expanded"),"false");
      await page.click("#gallery-menu");
      await page.keyboard.press("Escape");
      await page.waitForSelector("#gallery-actions",{state:"hidden"});
    }
    const photo = page.locator('[data-photo-id="first"] .photo');
    if (mobile) await photo.tap();
    else await photo.click();
    await page.waitForFunction(() => document.querySelector(".lightbox img")?.naturalWidth === 192);
    await page.click("#rotate-media");
    if (mobile) {
      await page.tap("#offline-media");
      await page.waitForSelector('#offline-media:text("Remove offline")');
      const saved = await page.evaluate(async () => {
        const { savedFiles, saveOriginal, savedBlob, removeSaved } = await import("/offline.js");
        const email = "sample@example.org";
        const photo = { id:"second", name:"Large", mimeType:"image/png" };
        await saveOriginal(photo, email, new AbortController().signal);
        const item = (await savedFiles()).find(file => file.id === "second");
        const file = await savedBlob(item);
        const last = new Uint8Array(await file.slice(-1).arrayBuffer())[0];
        await removeSaved(item.id, email);
        return [!!item.original, file.size > 5 * 1024 * 1024, last, await savedBlob(item) === null];
      });
      assert.deepEqual(saved, [false, true, 123, true]);
      await page.setViewportSize({width:640,height:320});
      await fits();
      await page.tap("#close-lightbox");
      await page.waitForFunction(() => !!navigator.serviceWorker?.controller);
      await context.setOffline(true);
      await page.waitForSelector(".brand:text('Saved offline')");
      await page.reload({waitUntil:"domcontentloaded"});
      await page.waitForSelector(".brand:text('Saved offline')");
      await photo.tap();
      await page.waitForFunction(() => document.querySelector(".lightbox img")?.naturalWidth === 192);
    } else {
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Escape");
      await page.waitForSelector(".lightbox", {state:"detached"});
      await page.click("#upload-media");
      assert.ok(await page.isDisabled("#drive-upload-form button"));
      await page.setInputFiles("#drive-upload-file",{name:"photo.jpg",mimeType:"image/jpeg",buffer:Buffer.from("sample")});
      await page.waitForSelector(".selection:text('photo.jpg')");
      assert.ok(await page.isEnabled("#drive-upload-form button"));
      await page.keyboard.press("Escape");
      await page.waitForSelector("#drive-upload-form",{state:"detached"});
    }
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

module.exports = async origin => {
  for (const name of ["firefox","webkit","chromium"]) {
    const browser = await engines[name].launch({headless:true});
    try {
      for (const mobile of [false,true]) {
        const label = name + (mobile ? " touch / standalone" : " desktop");
        try {
          await exercise(browser, name, origin, mobile);
          console.log("Passed", label);
        } catch (error) {
          console.error(label, error.message.slice(0,500));
          process.exitCode = 1;
        }
      }
    } finally { await browser.close(); }
  }
};
