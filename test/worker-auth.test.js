import { applyGalleryMigrations, localD1 } from "../test-support/gallery-db.js";
import test from "node:test";
import assert from "node:assert/strict";
import worker, { parseServiceAccountJson } from "../src/worker.js";

const SESSION_SECRET = "test-session-secret";
const ADMIN_EMAILS = "admin-one@gmail.com,admin-two@gmail.com";

async function sessionCookie(email, name) {
  const body = Buffer.from(JSON.stringify({
    sub: "gallery",
    name,
    email,
    exp: Math.floor(Date.now() / 1000) + 60
  })).toString("base64url");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(SESSION_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = new Uint8Array(await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(body)
  ));
  return `gallery_session=${body}.${Buffer.from(signature).toString("base64url")}`;
}

function testEnvironment(initialViewers = []) {
  const viewers = new Map(initialViewers.map(email => [email, {
    email,
    added_by: "admin-one@gmail.com",
    created_at: "2026-01-01T00:00:00.000Z"
  }]));
  const accessRequests = new Map();
  const DB = {
    prepare(sql) {
      let params = [];
      return {
        bind(...values) {
          params = values;
          return this;
        },
        async first() {
          const email = params[0];
          if (sql.includes("FROM access_requests")) {
            return accessRequests.get(email) || null;
          }
          return viewers.get(email) || null;
        },
        async all() {
          if (sql.includes("FROM access_requests")) {
            return { results: [...accessRequests.values()].filter(request => !request.resolved_at) };
          }
          return { results: [...viewers.values()] };
        },
        async run() {
          if (sql.startsWith("INSERT INTO access_requests")) {
            const [email, requestedBy] = params;
            accessRequests.set(email, {
              email,
              requested_at: "2026-01-01T00:00:00.000Z",
              requested_by: requestedBy || null,
              resolved_at: null
            });
          } else if (sql.startsWith("INSERT")) {
            const [email, addedBy] = params;
            if (!viewers.has(email)) viewers.set(email, {
              email,
              added_by: addedBy,
              created_at: "2026-01-01T00:00:00.000Z"
            });
          } else if (sql.startsWith("UPDATE access_requests")) {
            const [email] = params;
            const request = accessRequests.get(email);
            if (request) request.resolved_at = "2026-01-01T00:00:00.000Z";
          } else if (sql.startsWith("DELETE")) {
            viewers.delete(params[0]);
          }
          return { success: true };
        }
      };
    }
  };
  return {
    viewers,
    accessRequests,
    env: { DB, SESSION_SECRET, ADMIN_EMAILS }
  };
}

async function call(path, { method = "GET", cookie, body } = {}, env = testEnvironment().env) {
  const headers = new Headers();
  if (cookie) headers.set("Cookie", cookie);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return worker.fetch(new Request(`https://gallery.test${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  }), env);
}

test("retired duplicate routes are unavailable to admins",async ()=>{
  const {env}=testEnvironment();
  const cookie=await sessionCookie("admin-one@gmail.com");
  for (const method of ["GET","POST"]) {
    assert.equal((await call("/api/admin/duplicates",{cookie,method},env)).status,404);
  }
});

test("accepts a service-account JSON string wrapped in single quotes", () => {
  const json = '{"type":"service_account","client_email":"book@project.iam.gserviceaccount.com","private_key":"-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----\\n"}';
  assert.deepEqual(parseServiceAccountJson(`'${json}'`), JSON.parse(json));
  assert.deepEqual(parseServiceAccountJson(json), JSON.parse(json));
});

test("normalizes the local OAuth start host to localhost", async () => {
  const env = {
    ...testEnvironment().env,
    GOOGLE_CLIENT_ID: "gallery-client",
    GOOGLE_CLIENT_SECRET: "gallery-secret"
  };
  const response = await worker.fetch(
    new Request("http://127.0.0.1:8787/auth/google"),
    env
  );
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "http://localhost:8787/auth/google");
});

test("disables the old password route and protects gallery and media endpoints", async () => {
  const env = testEnvironment().env;
  assert.equal((await call("/api/login", { method: "POST", body: {} }, env)).status, 404);
  assert.equal((await call("/api/photos", {}, env)).status, 401);
  assert.equal((await call("/api/media/file-id", {}, env)).status, 401);
  assert.equal((await call("/api/media/file-id", { method: "HEAD" }, env)).status, 401);
  assert.equal((await call("/api/thumbnail/file-id", {}, env)).status, 401);
  assert.equal((await call("/api/admin/viewers", {}, env)).status, 401);
});

test("admin can add Gmail viewers, rejects other domains, and revoke access immediately", async () => {
  const { env, viewers } = testEnvironment();
  const cookie = await sessionCookie("admin-one@gmail.com");

  const added = await call("/api/admin/viewers", {
    method: "POST",
    cookie,
    body: { email: "Family.Member@gmail.com" }
  }, env);
  assert.equal(added.status, 200);
  assert.equal((await added.json()).email, "family.member@gmail.com");
  assert.equal(viewers.has("family.member@gmail.com"), true);

  const invalid = await call("/api/admin/viewers", {
    method: "POST",
    cookie,
    body: { email: "person@example.com" }
  }, env);
  assert.equal(invalid.status, 400);

  const viewerCookie = await sessionCookie("family.member@gmail.com");
  assert.equal((await call("/api/me", { cookie: viewerCookie }, env)).status, 200);
  assert.equal((await call("/api/admin/viewers", { cookie: viewerCookie }, env)).status, 401);

  const removed = await call("/api/admin/viewers", {
    method: "DELETE",
    cookie,
    body: { email: "family.member@gmail.com" }
  }, env);
  assert.equal(removed.status, 200);
  assert.equal(viewers.has("family.member@gmail.com"), false);
  const revokedSession = await call("/api/me", { cookie: viewerCookie }, env);
  assert.equal(revokedSession.status, 200);
  assert.equal((await revokedSession.json()).authenticated, false);
  assert.equal((await call("/api/media/file-id", { cookie: viewerCookie }, env)).status, 401);
});

test("approved users can load gallery feature metadata and favorites", async () => {
  const { env } = testEnvironment(["family.member@gmail.com"]);
  const viewerCookie = await sessionCookie("family.member@gmail.com");
  const features = await call("/api/features", { cookie: viewerCookie }, env);
  assert.equal(features.status, 200);
  assert.equal(Array.isArray((await features.json()).favorites), true);

  const favorited = await call("/api/features", {
    method: "POST",
    cookie: viewerCookie,
    body: { action: "favorite", fileId: "drive-file-1" }
  }, env);
  assert.equal(favorited.status, 200);
});

test("approved users can request authorization for others and admins can approve or reject them", async () => {
  const { env, accessRequests, viewers } = testEnvironment(["family.member@gmail.com"]);
  const viewerCookie = await sessionCookie("family.member@gmail.com");

  const submitted = await call("/api/request-viewer", {
    method: "POST",
    cookie: viewerCookie,
    body: { email: "New.Member@gmail.com" }
  }, env);
  assert.equal(submitted.status, 200);
  assert.equal((await submitted.json()).requestedBy, "family.member@gmail.com");
  assert.equal(accessRequests.get("new.member@gmail.com").requested_by, "family.member@gmail.com");

  const unauthorized = await call("/api/request-viewer", {
    method: "POST",
    body: { email: "another@gmail.com" }
  }, env);
  assert.equal(unauthorized.status, 401);

  const adminCookie = await sessionCookie("admin-one@gmail.com");
  const approved = await call("/api/admin/access-request", {
    method: "POST",
    cookie: adminCookie,
    body: { email: "new.member@gmail.com" }
  }, env);
  assert.equal(approved.status, 200);
  assert.equal(viewers.has("new.member@gmail.com"), true);

  await call("/api/request-viewer", {
    method: "POST",
    cookie: viewerCookie,
    body: { email: "Rejected.Member@gmail.com" }
  }, env);
  const rejected = await call("/api/admin/access-request", {
    method: "DELETE",
    cookie: adminCookie,
    body: { email: "rejected.member@gmail.com" }
  }, env);
  assert.equal(rejected.status, 200);
  assert.equal(viewers.has("rejected.member@gmail.com"), false);
});

test("non-admin user can submit an access request and an administrator can approve or dismiss it", async () => {
  const { env, accessRequests, viewers } = testEnvironment();

  const submitted = await call("/api/access-request", {
    method: "POST",
    body: { email: "Pending.User@gmail.com" }
  }, env);
  assert.equal(submitted.status, 200);
  assert.equal((await submitted.json()).email, "pending.user@gmail.com");
  assert.equal(accessRequests.has("pending.user@gmail.com"), true);

  const invalid = await call("/api/access-request", {
    method: "POST",
    body: { email: "person@example.com" }
  }, env);
  assert.equal(invalid.status, 400);

  const adminCookie = await sessionCookie("admin-one@gmail.com");
  const approved = await call("/api/admin/access-request", {
    method: "POST",
    cookie: adminCookie,
    body: { email: "pending.user@gmail.com" }
  }, env);
  assert.equal(approved.status, 200);
  assert.equal(viewers.has("pending.user@gmail.com"), true);
  assert.equal(accessRequests.get("pending.user@gmail.com").resolved_at !== null, true);

  await call("/api/access-request", {
    method: "POST",
    body: { email: "dismiss.me@gmail.com" }
  }, env);
  const dismissed = await call("/api/admin/access-request", {
    method: "DELETE",
    cookie: adminCookie,
    body: { email: "dismiss.me@gmail.com" }
  }, env);
  assert.equal(dismissed.status, 200);
  assert.equal(viewers.has("dismiss.me@gmail.com"), false);
});

test("viewer cannot modify the allowlist and administrator access cannot be revoked there", async () => {
  const { env } = testEnvironment(["viewer@gmail.com"]);
  const viewerCookie = await sessionCookie("viewer@gmail.com");
  const adminCookie = await sessionCookie("admin-two@gmail.com");

  assert.equal((await call("/api/admin/viewers", {
    method: "DELETE",
    cookie: viewerCookie,
    body: { email: "viewer@gmail.com" }
  }, env)).status, 401);
  assert.equal((await call("/api/admin/viewers", {
    method: "DELETE",
    cookie: adminCookie,
    body: { email: "admin-one@gmail.com" }
  }, env)).status, 409);
});

test("profiles return the current account name and support older sessions", async () => {
  const email = "family.member@gmail.com";
  const { env } = testEnvironment([email]);
  for (const name of ["മീന", undefined]) {
    const cookie = await sessionCookie(email, name);
    const user = await (await call("/api/me", { cookie }, env)).json();
    assert.equal(user.name, name ?? null);
    assert.equal(user.email, email);
  }
  const guest = await (await call("/api/me", {}, env)).json();
  assert.equal(guest.name, null);
  assert.equal(guest.email, null);
});

test("accounts receive only their own favorites and media alert setting", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  applyGalleryMigrations(db);
  const { env } = testEnvironment();
  env.DB = { prepare(sql) {
    const stmt = db.prepare(sql);
    const bind = (...params) => ({
      first: () => stmt.get(...params),
      all: () => ({ results: stmt.all(...params) }),
      run: () => stmt.run(...params)
    });
    return { bind, ...bind() };
  }};
  const [a, b] = await Promise.all(ADMIN_EMAILS.split(",").map(email => sessionCookie(email)));
  async function toggle(cookie, fileId) {
    const response = await call("/api/features", {cookie, method:"POST", body:{action:"favorite", fileId}}, env);
    assert.equal(response.status, 200);
  }
  await toggle(a, "shared");
  await toggle(b, "shared");
  await toggle(a, "shared");
  await toggle(a, "private");
  for (const [cookie, file] of [[a,"private"],[b,"shared"]]) {
    const data = await (await call("/api/features", {cookie}, env)).json();
    assert.deepEqual(data, {
      favorites: [{ file_id: file }]
    });
  }
  const retired = await call("/api/features", {
    cookie:a, method:"POST", body:{action:"activity"}
  }, env);
  assert.equal(retired.status, 400);
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'activity_log'").get(), undefined);
});

test("upload responses keep Drive links, IDs and provider errors server-side", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  applyGalleryMigrations(db);
  const { env } = testEnvironment();
  Object.assign(env, {
    UPLOAD_FOLDER_ID: "private-folder", UPLOAD_REFRESH_TOKEN: "mock",
    GOOGLE_CLIENT_ID: "mock", GOOGLE_CLIENT_SECRET: "mock",
    DB: { prepare(sql) {
      const stmt = db.prepare(sql);
      return { bind: (...args) => ({ first: () => stmt.get(...args), run: () => stmt.run(...args) }) };
    }}
  });
  const cookie = await sessionCookie("admin-one@gmail.com");
  const link = "https://drive.example/folders/private-folder";
  let mode = "start-error";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/token")) return Response.json({ access_token: "mock" });
    if (url.includes("/generateIds")) return Response.json({ids:["private-file"]});
    if (options.method === "POST") {
      if (mode === "start-error") return new Response(link, {status:403});
      return new Response(null, {headers:{location:link + "/session"}});
    }
    if (mode === "chunk-error") return new Response(link, {status:403});
    if (mode === "partial") return new Response(null, {status:308,headers:{range:"bytes=0-1"}});
    if (mode === "missing-id") return Response.json({});
    if (mode === "throw") throw new Error(link);
    return Response.json({ id:"private-file", parents:["private-folder"], webViewLink:link });
  });
  const start = () => call("/api/upload/start", {
    method:"POST", cookie, body:{name:"photo.jpg",mimeType:"image/jpeg",sizeBytes:1}
  }, env);
  const failed = await start();
  assert.equal(failed.status,502);
  assert.doesNotMatch(await failed.text(), /private-folder/);
  for (mode of ["chunk-error","throw","missing-id","success"]) {
    const started = await (await start()).json();
    assert.deepEqual(Object.keys(started).sort(), ["ok","uploadId"]);
    const query = "?uploadId=" + started.uploadId;
    const response = await worker.fetch(new Request("https://gallery.test/api/upload/chunk" + query + "&offset=0", {
      method:"PUT",headers:{cookie},body:new Uint8Array([1])
    }), env);
    if (mode !== "success") {
      assert.equal(response.status,502);
      assert.doesNotMatch(await response.text(), /private-folder/);
      continue;
    }
    assert.deepEqual(await response.json(), { ok:true, uploadedBytes:1, complete:true });
    const status = await call("/api/upload/status" + query, {cookie}, env);
    assert.deepEqual(await status.json(), {size_bytes:1, uploaded_bytes:1, status:"complete"});
    assert.equal(db.prepare("SELECT sum(photos) AS n FROM upload_totals").get().n, 1);
  }
  mode = "throw";
  const lost = await (await start()).json();
  const query = "?uploadId=" + lost.uploadId;
  const interrupted = await worker.fetch(new Request("https://gallery.test/api/upload/chunk" + query + "&offset=0", {
    method:"PUT",headers:{cookie},body:new Uint8Array([1])
  }),env);
  assert.equal(interrupted.status,502);
  assert.equal((await call("/api/upload/status"+query,{cookie},env)).status,502);
  mode = "success";
  const recovered = await call("/api/upload/status"+query,{cookie},env);
  assert.deepEqual(await recovered.json(),{size_bytes:1,uploaded_bytes:1,status:"complete"});
  const started = await call("/api/upload/start", {
    method:"POST", cookie, body:{name:"another.jpg",mimeType:"image/jpeg",sizeBytes:6}
  }, env);
  const {uploadId} = await started.json();
  const chunk = (offset, size) => worker.fetch(new Request(
    "https://gallery.test/api/upload/chunk?uploadId=" + uploadId + "&offset=" + offset,
    {method:"PUT",headers:{cookie},body:new Uint8Array(size)}
  ), env);
  mode = "partial";
  assert.deepEqual(await (await chunk(0,4)).json(), {ok:true, uploadedBytes:2, complete:false});
  assert.equal((await chunk(4,2)).status,409);
  mode = "success";
  assert.deepEqual(await (await chunk(2,4)).json(), {ok:true, uploadedBytes:6, complete:true});
  assert.equal(db.prepare("SELECT resumable_uri FROM upload_sessions WHERE id=?").get(uploadId).resumable_uri, null);
});

test("uploads pass through photo and video bytes and preserve valid modification dates", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  applyGalleryMigrations(db);
  const { env } = testEnvironment();
  Object.assign(env, {
    UPLOAD_FOLDER_ID:"folder", UPLOAD_REFRESH_TOKEN:"mock", GOOGLE_CLIENT_ID:"id", GOOGLE_CLIENT_SECRET:"secret",
    DB:{prepare(sql) {
      const stmt = db.prepare(sql);
      return {bind: (...args) => ({first: () => stmt.get(...args), run: () => stmt.run(...args)})};
    }}
  });
  const cookie = await sessionCookie("admin-one@gmail.com");
  let metadata, transferred;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/token")) return Response.json({access_token:"mock"});
    if (url.includes("/generateIds")) return Response.json({ids:["private-file"]});
    if (options.method === "POST") {
      metadata = JSON.parse(options.body);
      return new Response(null, {headers:{location:"https://drive.example/session"}});
    }
    transferred = options.body;
    return Response.json({id:"private-file"});
  });
  const date = "2018-04-05T06:07:08.901Z";
  for (const [name, mimeType, data] of [
    ["original.jpg","image/jpeg",[255,216,255,225,0,8,69,120,105,102,0,0,255,217]],
    ["original.mp4","video/mp4",[0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0]]
  ]) {
    const bytes = new Uint8Array(data);
    for (const lastModified of [undefined, "invalid", Number.MAX_SAFE_INTEGER, Date.parse(date)]) {
      const start = await call("/api/upload/start", {
        method:"POST",cookie,body:{name,mimeType,sizeBytes:bytes.length,lastModified}
      },env);
      assert.equal(start.status,200);
      assert.equal(metadata.name,name);
      assert.equal(metadata.mimeType,mimeType);
      assert.equal(metadata.modifiedTime,lastModified === Date.parse(date) ? date : undefined);
      const {uploadId} = await start.json();
      transferred = null;
      const result = await worker.fetch(new Request("https://gallery.test/api/upload/chunk?offset=0&uploadId=" + uploadId, {
        method:"PUT",headers:{cookie},body:bytes
      }),env);
      assert.equal(result.status,200);
      assert.deepEqual(transferred,bytes);
    }
  }
});

test("upload notices group across days and each admin dismisses only their own snapshot", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  applyGalleryMigrations(db);
  const { env } = testEnvironment();
  env.DB = {prepare(sql) {
    const stmt = db.prepare(sql);
    const bind = (...args) => ({
      first: () => stmt.get(...args),
      all: () => ({results:stmt.all(...args)}),
      run: () => stmt.run(...args)
    });
    return {bind,...bind()};
  }};
  const [one,two] = await Promise.all(ADMIN_EMAILS.split(",").map(email => sessionCookie(email)));
  const uploader = "uploader@gmail.com";
  db.prepare("INSERT INTO allowed_viewers(email,added_by) VALUES (?, 'admin')").run(uploader);
  const upload = (id,email,type) => {
    db.prepare("INSERT INTO upload_sessions(id,email,name,mime_type,size_bytes,status) VALUES (?,?,'secret',?,10,'uploading')").run(id,email,type);
    db.prepare("UPDATE upload_sessions SET status='complete',updated_at=? WHERE id=?").run("2026-01-0"+id+"T01:00:00Z",id);
  };
  const list = async cookie => (await (await call("/api/admin/viewers",{cookie},env)).json()).uploadNotices;
  const dismiss = (cookie,body) => call("/api/admin/upload-notices/dismiss",{cookie,method:"POST",body},env);
  upload("1",uploader,"image/jpeg");
  upload("2",uploader,"video/mp4");
  const [snapshot] = await list(one);
  assert.equal(snapshot.new_photos,1);
  assert.equal(snapshot.new_videos,1);
  assert.equal((await list(one)).length,1);
  assert.equal((await dismiss(await sessionCookie(uploader),snapshot)).status,401);
  upload("3",uploader,"image/jpeg");
  assert.equal((await dismiss(one,snapshot)).status,200);
  const [newer] = await list(one);
  assert.equal(newer.new_photos,1);
  assert.equal(newer.new_videos,0);
  await dismiss(one,newer);
  await dismiss(one,snapshot);
  assert.deepEqual(await list(one),[]);
  assert.equal((await list(two))[0].new_photos,2);
  upload("4","another@gmail.com","video/mp4");
  assert.equal((await list(one)).length,1);
  assert.equal((await list(two)).length,2);
});

test("visit time survives retries, delayed pulses, and page close without double counting", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  applyGalleryMigrations(db);
  const { env } = testEnvironment();
  env.DB = {
    prepare(sql) {
      const statement = db.prepare(sql);
      return { bind: (...args) => {
        const params = Object.fromEntries(args.map((value, i) => ["?" + (i + 1), value]));
        return {
          first: () => statement.get(params),
          run: () => ({ meta: statement.run(params) })
        };
      }};
    },
    batch: statements => statements.map(s => s.run())
  };
  const cookie = await sessionCookie("admin-one@gmail.com");
  const other = await sessionCookie("admin-two@gmail.com");
  const visit = (action, body, who = cookie) => call("/api/analytics/" + action, { method:"POST", cookie:who, body }, env);
  const { sessionId } = await (await visit("start", {})).json();
  db.prepare("UPDATE website_visit_sessions SET start_at = datetime('now','-120 seconds')").run();
  for (const elapsed of [10, 10, 8, 31]) assert.equal((await visit("pulse", {sessionId, elapsed})).status, 200);
  assert.equal((await visit("pulse", {sessionId, elapsed:50}, other)).status, 404);
  assert.equal((await visit("pulse", {sessionId, elapsed:-1})).status, 400);
  assert.equal((await visit("pulse", {sessionId, seconds:2})).status, 200);
  assert.equal(db.prepare("SELECT duration_seconds FROM website_visit_sessions").get().duration_seconds, 33);
  assert.equal((await visit("end", {sessionId, elapsed:35})).status, 200);
  assert.equal((await visit("end", {sessionId, elapsed:36})).status, 200);
  assert.equal((await visit("pulse", {sessionId, elapsed:45})).status, 404);
  assert.equal(db.prepare("SELECT total_seconds FROM website_visit_totals").get().total_seconds, 35);
  assert.equal(db.prepare("SELECT duration_seconds FROM website_visit_sessions").get().duration_seconds, 35);
});

test("daily D1 read exhaustion reports the reset instead of a Drive failure", async () => {
  const DB = {prepare() { throw new Error("D1_ERROR: exceeded D1's free tier daily row read limit"); }};
  const cookie = await sessionCookie("admin-one@gmail.com");
  for (const path of ["/api/refresh", "/api/admin/media"]) {
    const response = await call(path, {cookie, method:"POST", body:{action:"refetch"}}, {DB, SESSION_SECRET, ADMIN_EMAILS});
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /5:30 AM IST/);
    const delay = Number(response.headers.get("Retry-After"));
    assert.ok(delay > 0 && delay <= 86400);
  }
});

test("an active lease reports busy across both refresh routes without contacting Drive", async t => {
  const {DatabaseSync}=await import("node:sqlite");
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  applyGalleryMigrations(db);
  db.exec("INSERT INTO gallery_sync VALUES (1,'v2:active',unixepoch()+60)");
  const env = {DB:localD1(db), SESSION_SECRET, ADMIN_EMAILS};
  const cookie = await sessionCookie("admin-one@gmail.com");
  for (const path of ["/api/refresh","/api/admin/media"]) {
    const response = await call(path,{cookie,method:"POST",body:{action:"refetch"}},env);
    assert.equal(response.status,409);
    assert.equal(response.headers.get("Retry-After"),"15");
    const result = await response.json();
    assert.equal(result.status,"busy");
    assert.match(result.error,/already in progress/);
  }
  const previousClient = await call("/api/photos?refresh=1",{cookie},env);
  assert.equal(previousClient.status,200);
  assert.equal((await previousClient.json()).refresh.status,"busy");
  assert.equal(db.prepare("SELECT owner FROM gallery_sync").get().owner,"v2:active");
});
