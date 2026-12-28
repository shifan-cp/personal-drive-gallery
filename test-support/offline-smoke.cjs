// Run with playwright-core available and Edge installed. Only uses loopback and synthetic data.
const { chromium } = require("playwright-core");
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { extname } = require("node:path");
const assert = require("node:assert/strict");
const image = readFileSync("public/icon-192.png");
const types = {".html":"text/html",".js":"text/javascript",".css":"text/css",".webmanifest":"application/manifest+json",".png":"image/png",".ico":"image/x-icon"};
let signedIn = true;
// A synthetic moving dot avoids depending on the host's real-time canvas encoder.
const video = readFileSync("test-support/moving-dot.webm");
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
  if (path === "/api/media/second" && req.headers["x-offline-account"]) {
    return send("image/png", Buffer.concat([image, Buffer.alloc(5 * 1024 * 1024, 123)]));
  }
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

async function checkScaling(browser, origin) {
  const phone = await browser.newPage({ viewport:{width:320,height:640}, isMobile:true, hasTouch:true, serviceWorkers:"block" });
  phone.setDefaultTimeout(12000);
  const session = await phone.context().newCDPSession(phone);
  await session.send("Emulation.setCPUThrottlingRate", {rate:4});
  await phone.addInitScript(() => {
    Object.defineProperty(navigator, "deviceMemory", {value:2});
    Object.defineProperty(navigator, "hardwareConcurrency", {value:2});
    Object.defineProperty(navigator, "standalone", {value:true});
  });
  let active = 0, peak = 0;
  await phone.route("**/api/thumbnail/**", async route => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 60));
    active--;
    await route.fulfill({body:image,contentType:"image/png"});
  });
  await phone.route("**/api/photos?*", route => {
    const params = new URL(route.request().url()).searchParams;
    const limit = Number(params.get("limit"));
    const start = Number(params.get("cursor") || 0) || (Number(params.get("page") || 1)-1)*limit;
    return route.fulfill({json:{
      summary:{total:100000,matched:100000,months:["2025-05"]},
      page:{size:limit,offset:params.has("page") ? start : undefined,older:String(start+limit),newer:start ? String(start-limit) : null},
      photos:Array.from({length:limit},(_,i) => ({
        id:String(i+start),name:"Sample " + (i+start), mimeType:i%2 ? "video/webm" : "image/png",
        width:4000,height:3000,modifiedTime:"2025-05-01T12:00:00Z"
      }))
    }});
  });
  try {
    await phone.goto(origin);
    let releaseUpload;
    const heldUpload = new Promise(resolve => { releaseUpload = resolve; });
    await phone.route("**/api/upload/start", route => route.fulfill({json:{uploadId:"scroll"}}));
    await phone.route("**/api/upload/chunk**", async route => {
      await heldUpload;
      await route.abort();
    });
    await phone.tap("#upload-media");
    await phone.setInputFiles("#drive-upload-file", {name:"scroll.png", mimeType:"image/png", buffer:image});
    const sending = phone.waitForRequest("**/api/upload/chunk**");
    await phone.tap("#drive-upload-form button");
    await sending;
    await phone.tap("#minimize-upload");
    await phone.locator(".photo").nth(40).evaluate(el=>el.scrollIntoView({block:"center"}));
    await phone.waitForFunction(() => document.querySelectorAll(".photo-thumbnail")[40]?.naturalWidth > 0);
    await phone.evaluate(() => window.dispatchEvent(new Event("offline")));
    await phone.tap(".compact-upload");
    await phone.keyboard.press("Escape");
    await phone.waitForSelector(".compact-upload");
    releaseUpload();
    await phone.waitForSelector('.compact-upload:has-text("interrupted")');
    await phone.tap(".compact-upload");
    await phone.waitForSelector('#drive-upload-form button:text("Retry")');
    await phone.tap("#close-upload");
    await phone.waitForFunction(() => document.querySelectorAll(".photo-thumbnail[src]").length >= 4);
    assert.equal(await phone.locator(".photo-card").count(),48);
    assert.equal(await phone.locator("video").count(),0);
    assert.ok(peak > 0 && peak <= 2, "Peak thumbnail requests: " + peak);
    await phone.locator(".photo").first().tap();
    await phone.waitForSelector('.lightbox img[src*="preview=lite"]');
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await phone.tap("#load-original");
    await phone.waitForSelector('.lightbox img[src="/api/media/0"]');
    await phone.tap("#close-lightbox");
    await phone.locator('[data-direction="older"]').first().tap();
    await phone.waitForSelector('[data-photo-id="48"]');
    const picker = phone.locator(".page-picker").first();
    assert.match(await picker.innerText(),/Page 2 of 2084/);
    await picker.tap();
    await phone.tap('form [data-page="5"]');
    await phone.waitForSelector('[data-photo-id="192"]');
    await picker.tap();
    await phone.fill(".gallery-pages input","21");
    await phone.tap('.gallery-pages button[type="submit"]');
    await phone.waitForSelector('[data-photo-id="960"]');
    assert.match(await picker.innerText(),/Page 21 of 2084/);
    assert.equal(await phone.innerText(".bottom-pages [aria-current]"),"21");
    assert.ok(await phone.isVisible('.bottom-pages [data-page="2084"]'));
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await phone.tap('.bottom-pages [data-page="1"]');
    await phone.waitForSelector('[data-photo-id="0"]');
    await phone.tap("#gallery-menu");
    await phone.selectOption('[data-setting="performance"]',"full");
    await phone.waitForFunction(() => document.querySelectorAll(".photo-card").length === 160);
    assert.equal(await phone.locator("video").count(),0);
    await phone.reload();
    await phone.waitForSelector(".photo-card");
    assert.equal(await phone.getAttribute("html","data-performance"),"full");
    assert.equal(await phone.locator(".photo-card").count(),160);
    console.log("Passed 100,000-item album with 4x CPU slowdown, Lite previews, paging and manual Full mode");
  } finally { await phone.close(); }
}

async function checkRecovery(browser, origin) {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(6000);
  let removed = false, starts = 0, chunks = 0, refreshSteps = 0, background = true;
  await page.route("**/api/refresh", route => {
    const body = route.request().postDataJSON();
    if (background) {
      background = false;
      assert.equal(body.action, "refetch");
      return route.fulfill({json:{status:"complete",activeCount:4}});
    }
    if (++refreshSteps === 1) {
      assert.equal(body.afterUpload,true);
      return route.fulfill({status:409,json:{error:"A refresh is already in progress."}});
    }
    if (refreshSteps === 2) return route.fulfill({status:202,json:{status:"pending",job:"one",processed:160}});
    if (refreshSteps === 3) {
      assert.equal(body.job,"one");
      return route.fulfill({json:{status:"complete",activeCount:4}});
    }
    return route.fulfill({status:503,json:{error:"Drive took too long to respond."}});
  });
  await page.route("**/api/photos**", route => {
    const params = new URL(route.request().url()).searchParams;

    const older = params.get("cursor") === "next";
    const ids = older ? (removed ? ["last"] : ["old","last"]) : ["first","second"];
    return route.fulfill({json:{
      photos:ids.map(id => ({id,name:id,mimeType:"image/png",favorite:true,modifiedTime:"2025-05-01T12:00:00Z"})),
      summary:{total:4,matched:removed?3:4,months:["2025-05"]}, pendingFiles:background ? 160 : null,
      page:older ? {newer:"prev"} : {older:"next"}, refreshFailed:params.has("refresh")
    }});
  });
  await page.route("**/api/features", route => {
    removed = true;
    return route.fulfill({json:{favorited:false}});
  });
  await page.route("**/api/upload/**", route => {
    const url = route.request().url();
    if (url.includes("/start")) {
      starts++;
      return route.fulfill({json:{uploadId:"test"}});
    }
    if (url.includes("/status")) return route.fulfill({json:{status:"complete"}});
    chunks++;
    return route.abort();
  });
  await page.goto(origin);
  await page.waitForSelector('.refresh-feedback:has-text("160 files checked")');
  await page.click('#retry-refresh:text("Finish now")');
  await page.waitForSelector('.refresh-feedback',{state:"hidden"});
  await page.click('[data-media-filter="favorite"]');
  await page.locator('[data-direction="older"]').first().click();
  await page.hover('[data-photo-id="old"] .photo');
  await page.click('[data-photo-id="old"] .card-favorite');
  await page.waitForSelector('[data-photo-id="old"]',{state:"detached"});
  assert.equal(await page.locator('[data-photo-id="last"]').count(),1);
  await page.click("#upload-media");
  await page.setInputFiles("#drive-upload-file", {name:"test.png", mimeType:"image/png", buffer:image});
  await page.click("#drive-upload-form button");
  await page.waitForSelector('#drive-upload-form button:text("Retry")');
  await page.click("#drive-upload-form button");
  await page.waitForSelector('.refresh-feedback:has-text("already in progress")');
  await page.click("#retry-refresh");
  await page.waitForSelector('.gallery-status-toast:text("Album refreshed")');
  assert.equal(refreshSteps,3);
  assert.equal(starts,1);
  assert.equal(chunks,1);
  await page.click("#upload-media");
  await page.setInputFiles("#drive-upload-file", {name:"test.png", mimeType:"image/png", buffer:image});
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route("**/api/upload/chunk**", async route => { await held; await route.abort(); });
  const sending = page.waitForRequest("**/api/upload/chunk**");
  await page.click("#drive-upload-form button");
  await sending;
  await page.click("#close-upload");
  release();
  await page.waitForSelector('#drive-upload-form button:text("Resume")');
  await page.click("#close-upload");

  await page.click("#gallery-menu");
  await page.click("#refresh");
  await page.waitForSelector('.refresh-feedback:has-text("too long")');
  assert.equal(await page.locator("#gallery-content").count(),1);
  await page.close();
  console.log("Passed favorites pagination, upload pause, retry and refresh reporting.");
}

async function check() {
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  if (process.argv.includes("--compat")) {
    return require("./compat.cjs")("http://127.0.0.1:" + server.address().port);
  }
  const browser = await chromium.launch({channel:"msedge",headless:true});
  try {
    const context = await browser.newContext({viewport:{width:360,height:720}});
    await context.addInitScript(() => Object.defineProperty(navigator,"standalone",{value:true}));
    const origin = "http://127.0.0.1:"+server.address().port;
    await checkScaling(browser, origin);
    await checkRecovery(browser, origin);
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
    await desktop.route("**/api/me", route => route.fulfill({json:{authenticated:true,isAdmin:true,email:"sample@example.org"}}));
    let releaseSummary;
    const summary = new Promise(resolve => { releaseSummary = resolve; });
    await desktop.route("**/api/admin/viewers", async route => {
      await summary;
      await route.fulfill({json:{accessRequests:[{}]}});
    });
    await desktop.goto(origin);
    await desktop.waitForSelector(".photo-card");
    releaseSummary();
    await desktop.waitForSelector("#manage-access .request-badge", {state:"attached"});
    let dismissed=false;
    const pair={exact:false,files:["Original.jpg","WhatsApp image.jpg"].map((name,i)=>({
      id:i?"second":"first",name,width:i?640:3000,height:i?480:2250,bytes:5000,version:String(i)
    }))};
    await desktop.route("**/api/admin/duplicates**",route=>{
      if(route.request().method()==="POST") {
        dismissed=route.request().postDataJSON().action==="exclude";
        return route.fulfill({json:{ok:true}});
      }
      return route.fulfill({json:{stats:{indexed:2,total:2,pending:0,deferred:0},pairs:dismissed?[]:[pair]}});
    });
    await desktop.click("#gallery-menu");
    await desktop.click("#review-duplicates");
    await desktop.waitForSelector('.duplicate-file:has-text("Lower resolution"):has-text("WhatsApp image.jpg")');
    await desktop.setViewportSize({width:320,height:650});
    assert.ok(await desktop.locator(".duplicate-panel").evaluate(el=>el.scrollWidth<=el.clientWidth));
    await desktop.click(".exclude");
    await desktop.waitForSelector('#pairs:has-text("No matches")');
    await desktop.click("#undo-pair");
    await desktop.waitForSelector(".duplicate-file");
    await desktop.click("#done-review");
    await desktop.setViewportSize({width:1366,height:768});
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
    for (const [width,height] of [[320,568],[360,720],[390,844],[412,915],[740,360],[768,1024],[1440,900]]) {
      await page.setViewportSize({width,height});
      await checkLayout(".photo-card");
      if (width <= 430) {
        const title = await page.locator("#collection-title").boundingBox();
        const date = await page.locator("#album-date").boundingBox();
        assert.ok(title.x + title.width <= date.x && title.y < date.y + date.height, "Title and tools fit together");
        assert.ok(await page.locator(".brand-mark").isVisible());
      }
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
    for (const id of ["first","movie"]) {
      const cloud = page.locator('[data-photo-id="'+id+'"] .card-offline');
      if (id === "first") {
        await page.hover('[data-photo-id="first"] .photo');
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
    await page.waitForSelector('.lightbox video[src^="blob:"]');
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
    await page.waitForSelector('.lightbox video[src^="blob:"]');
    const movie = await page.locator(".lightbox video").elementHandle();
    await movie.evaluate(v => { v.loop = true; return v.play(); });
    await context.setOffline(false);
    await page.waitForSelector(".gallery-status-toast:text('Back online')");
    assert.ok(await movie.evaluate(v => v.isConnected && !v.paused));
    await page.goBack();
    await page.waitForSelector("#gallery-menu");
    await context.setOffline(true);
    await page.waitForSelector(".brand:text('Saved offline')");
    await page.hover('[data-photo-id="movie"] .photo');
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
    await page.hover('[data-photo-id="second"] .photo');
    await page.click(otherCloud);
    await second.waitForSelector(otherCloud+'[data-state="saved"]');
    await page.hover('[data-photo-id="second"] .photo');
    await page.click(otherCloud);
    await second.waitForSelector(otherCloud+'[data-state="save"]');
    await second.click("#gallery-menu");
    await second.click("#saved-files");
    await second.click(".photo");
    await second.waitForSelector(".lightbox img");
    const viewing = await second.locator(".lightbox img").elementHandle();
    await page.hover('[data-photo-id="second"] .photo');
    await page.click(otherCloud);
    await second.waitForSelector('[data-photo-id="second"]', {state:"attached"});
    await page.hover('[data-photo-id="second"] .photo');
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
