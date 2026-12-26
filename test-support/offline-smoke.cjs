// Run with playwright-core available and Edge installed. Only uses loopback and synthetic data.
const { chromium } = require("playwright-core");
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { extname } = require("node:path");
const assert = require("node:assert/strict");
const image = readFileSync("public/icon-192.png");
const types = {".html":"text/html",".js":"text/javascript",".css":"text/css",".webmanifest":"application/manifest+json",".png":"image/png",".ico":"image/x-icon"};
let signedIn = true;
let video;
const server = createServer((req,res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  const send = (type, data) => res.writeHead(200, {"content-type":type}).end(data);
  const json = data => send("application/json", JSON.stringify(data));
  if (path.startsWith("/api/thumbnail/")) res.setHeader("X-Thumbnail-Version","2025-05-01T12:00:00Z");
  if (path === "/api/me") return json({authenticated:signedIn,email:"sample@example.org"});
  if (path === "/api/logout") signedIn = false;
  if (path === "/api/photos") {
    const ids = req.headers["x-long-gallery"] ? Array.from({length:500},(_,i)=>String(i)) : ["first","second","movie"];
    return json({
      photos: ids.map(id => ({id,name:id,mimeType:id==="movie"?"video/webm":"image/png",modifiedTime:"2025-05-01T12:00:00Z"})),
      summary:{total:ids.length,matched:ids.length,months:["2025-05"]}, page:{}
    });
  }
  if (path === "/api/media/movie") return send("video/webm", video);
  if (path === "/api/media/first" && req.headers["x-offline-account"]) {
    return setTimeout(() => send("image/png", image), 500);
  }
  if (/^\/api\/(media|thumbnail)\//.test(path)) return send("image/png", image);
  if (path.startsWith("/api/")) return json({});
  const file = path === "/" ? "/index.html" : path;
  if (/^\/[\w.-]+$/.test(file) && types[extname(file)]) {
    try { return send(types[extname(file)], readFileSync("public"+file)); } catch {}
  }
  res.writeHead(404).end();
});

async function check() {
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  const browser = await chromium.launch({channel:"msedge",headless:true});
  try {
    const context = await browser.newContext({viewport:{width:360,height:720}});
    await context.addInitScript(() => Object.defineProperty(navigator,"standalone",{value:true}));
    const origin = "http://127.0.0.1:"+server.address().port;
    const mobile = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
      extraHTTPHeaders:{"x-long-gallery":"yes"}});
    const phone = await mobile.newPage();
    phone.on("pageerror", error => console.error(error.message));
    phone.setDefaultTimeout(8500);
    await phone.goto(origin);
    const hasThumbnail = async id => {
      await phone.waitForFunction(i => document.querySelectorAll(".photo-thumbnail")[i]?.naturalWidth > 0, id);
      await phone.waitForTimeout(3400);
      const saved = await phone.evaluate(async id => {
        const db = await new Promise(resolve => {
          const req = indexedDB.open("little-moments-thumbnails");
          req.onsuccess = () => resolve(req.result);
        });
        const keys = db.transaction("images").objectStore("images").getAllKeys();
        db.close();
        return new Promise(resolve => {
          keys.onsuccess = () => resolve(keys.result.some(key=>key[1].includes("/thumbnail/"+id+"?")));
        });
      }, id);
      assert.ok(saved, "Thumbnail missing for " + id);
    };
    await phone.locator(".photo").nth(10).evaluate(el=>el.scrollIntoView({block:"center"}));
    await hasThumbnail(10);
    await phone.click("#gallery-menu");
    await phone.click("#clear-thumbnails");
    assert.match(await phone.locator(".gallery-status-toast").innerText(), /Thumbnail cache cleared/);
    await phone.locator(".photo").nth(490).evaluate(el=>el.scrollIntoView({block:"center"}));
    await hasThumbnail(490);
    await phone.locator(".photo").nth(490).tap();
    const session = await mobile.newCDPSession(phone);
    for (const [type,x] of [["touchStart",300],["touchMove",180],["touchMove",90],["touchEnd",null]]) {
      await session.send("Input.dispatchTouchEvent",{type,touchPoints:x ? [{x,y:400}] : []});
    }
    await phone.waitForSelector('.lightbox[aria-label="491"]');
    await mobile.close();
    const desktop = await browser.newPage({viewport:{width:1366,height:768}});
    await desktop.goto(origin);
    await desktop.locator(".photo").first().click();
    assert.equal(await desktop.locator(".card-offline").count(),0);
    await desktop.keyboard.press("ArrowRight");
    await desktop.waitForSelector('.lightbox[aria-label="second"]');
    assert.equal(await desktop.locator("#offline-media").count(),0);
    await desktop.close();
    const open = async () => {
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      page.on("pageerror", error => console.error(error.message));
      await page.goto(origin);
      return page;
    };
    let page = await open();
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    const checkLayout = async selector => {
      await page.waitForSelector(selector);
      const overflow = await page.evaluate(() => {
        const problems = [];
        if (document.documentElement.scrollWidth > innerWidth) problems.push("page");
        for (const el of document.querySelectorAll(".lightbox-actions, .lightbox, .media-filter-option, .topbar, .date-filter")) {
          if (el.scrollWidth > el.clientWidth + 1) problems.push(el.className);
        }
        return problems;
      });
      assert.deepEqual(overflow, [], JSON.stringify(page.viewportSize()));
    };
    for (const [width,height] of [[320,568],[360,720],[740,360],[768,1024],[1440,900]]) {
      await page.setViewportSize({width,height});
      await checkLayout(".photo-card");
      await page.locator(".photo").first().click();
      await checkLayout(".lightbox");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !history.state?.galleryViewer);
    }
    await page.setViewportSize({width:360,height:720});
    await page.evaluate(() => scrollTo(0,0));
    const checkBack = async () => {
      const original = await page.evaluate(() => scrollY);
      await page.goBack();
      await page.waitForSelector(".lightbox", {state:"detached"});
      await page.waitForSelector("#gallery-content .photo-card");
      assert.equal(await page.evaluate(() => scrollY), original);
      assert.equal(await page.evaluate(() => document.querySelector("#app").inert), false);
    };
    video = Buffer.from(await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      ctx.fillRect(0,0,300,150);
      const stream = canvas.captureStream(0);
      const recorder = new MediaRecorder(stream,{mimeType:"video/webm;codecs=vp8"});
      const output = new Promise(resolve => recorder.ondataavailable = e => resolve(e.data));
      recorder.start();
      for (let i=0;i<12;i++) {
        ctx.fillStyle = i%2 ? "red" : "blue";
        ctx.fillRect(0,0,300,150);
        stream.getVideoTracks()[0].requestFrame();
        await new Promise(resolve => setTimeout(resolve,100));
      }
      recorder.stop();
      return [...new Uint8Array(await (await output).arrayBuffer())];
    }));
    for (const id of ["first","movie"]) {
      const cloud = page.locator('[data-photo-id="'+id+'"] .card-offline');
      if (id === "first") {
        await cloud.click();
        assert.equal(await page.locator(".lightbox").count(),0);
        assert.equal(await cloud.getAttribute("data-state"),"busy");
      }
      await page.click('[data-photo-id="'+id+'"] .photo');
      if (id === "movie") await page.click("#offline-media");
      if (id === "first") {
        await page.click("#next");
        await page.click("#prev");
      }
      await page.waitForSelector("#offline-media:text('Remove offline')");
      assert.equal(await cloud.getAttribute("data-state"),"saved");
      if (id === "movie") {
        await checkBack();
        await page.goForward();
        await page.waitForSelector(".lightbox video");
        await checkBack();
      }
      else {
        await page.click("#close-lightbox");
        await page.waitForFunction(() => !history.state?.galleryViewer);
      }
    }
    await context.setOffline(true);
    await page.waitForSelector(".brand:text('Saved offline')");
    await page.close();
    page = await open();
    await page.waitForSelector(".photo-card");
    assert.equal(await page.locator(".photo-card").count(),2);
    await page.click('[data-photo-id="movie"] .photo');
    const bytes = await page.evaluate(async () => {
      const file = await fetch(document.querySelector(".lightbox video").src);
      return [...new Uint8Array(await file.arrayBuffer())];
    });
    assert.ok(video.length > 200, "Sample video contains no frames");
    assert.ok(video.equals(Buffer.from(bytes)));
    await page.waitForFunction(() => {
      const v = document.querySelector(".lightbox video");
      if (v?.error) throw new Error(v.src+" "+v.error.message);
      return v?.videoWidth > 0;
    });
    await page.click("#prev");
    await page.click("#next");
    await checkBack();
    await page.click('[data-photo-id="movie"] .photo');
    const movie = await page.locator(".lightbox video").elementHandle();
    await movie.evaluate(v => { v.loop = true; return v.play(); });
    await context.setOffline(false);
    await page.waitForSelector(".gallery-status-toast:text('Back online')");
    assert.ok(await movie.evaluate(v => v.isConnected && !v.paused));
    await page.goBack();
    await page.waitForSelector("#gallery-menu");
    await context.setOffline(true);
    await page.waitForSelector(".brand:text('Saved offline')");
    await page.click('[data-photo-id="movie"] .card-offline');
    await page.waitForFunction(() => document.querySelectorAll(".photo-card").length === 1);
    await page.click(".photo");
    await page.waitForFunction(() => document.querySelector(".lightbox img")?.naturalWidth === 192);
    const original = await page.locator(".lightbox img").getAttribute("src");
    await context.setOffline(false);
    await page.waitForSelector(".gallery-status-toast:text('Back online')");
    assert.equal(await page.locator(".lightbox img").getAttribute("src"),original);
    await page.click("#close-lightbox");
    await page.waitForSelector("#gallery-menu");
    assert.equal(await page.locator(".photo-card").count(),3);
    const second = await open();
    const otherCloud = '[data-photo-id="second"] .card-offline';
    await page.click(otherCloud);
    await second.waitForSelector(otherCloud+'[data-state="saved"]');
    await page.click(otherCloud);
    await second.waitForSelector(otherCloud+'[data-state="save"]');
    await second.click("#gallery-menu");
    await second.click("#saved-files");
    await second.click(".photo");
    await second.waitForSelector(".lightbox img");
    const viewing = await second.locator(".lightbox img").elementHandle();
    await page.click(otherCloud);
    await second.waitForSelector('[data-photo-id="second"]', {state:"attached"});
    await page.click(otherCloud);
    await second.waitForSelector('[data-photo-id="second"]', {state:"detached"});
    assert.ok(await viewing.evaluate(image => image.isConnected));
    await page.locator(".photo").first().click();
    await page.click("#offline-media:text('Remove offline')");
    await second.waitForSelector(".empty:text('No offline files')");
    assert.equal(await second.locator(".lightbox,.photo-card").count(),0);
    await page.click("#offline-media:text-is('Offline')");
    await page.waitForSelector("#offline-media:text('Remove offline')");
    await page.click("#close-lightbox");
    await second.click(".photo");
    await second.waitForSelector(".lightbox img");
    await page.click("#gallery-menu");
    await page.click("#logout");
    await page.waitForSelector(".login-card");
    await second.waitForSelector(".login-card");
    assert.equal(await second.locator(".lightbox,.photo-card").count(),0);
    await second.close();
    await page.goto(origin+"/?error=not-authorized#email=sample%40example.org");
    await page.waitForSelector("#access-request-form");
    assert.equal(page.url(),origin+"/");
    assert.equal(await page.locator(".switch-account").getAttribute("href"),"/auth/google");
    await page.reload();
    assert.equal(await page.locator("#access-request-form input").inputValue(),"sample@example.org");
    await page.click("#access-request-form button");
    await page.waitForSelector("h2:text('Request sent')");
    await page.reload();
    await page.waitForSelector("h2:text('Request sent')");
    assert.equal(page.url(),origin+"/");
    await page.click(".back-signin");
    await page.waitForSelector(".google-signin");
    await context.setOffline(true);
    await page.reload();
    await page.waitForSelector(".empty:text('No offline files')");
    console.log("Passed: 500-item cache, swipe, keyboard, layouts, Back/Forward, saves, offline restart, playback, removal, reconnect and cross-window logout.");
  } finally {
    await browser.close();
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
