// Explicitly saved originals are separate from the disposable thumbnail cache.
let database;
function openDatabase() {
  if (database) return database;
  return database = new Promise((resolve, reject) => {
    const request = indexedDB.open("little-moments-offline", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("account");
      request.result.createObjectStore("files", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => {
    database = undefined;
    throw error;
  });
}

async function transaction(mode, action) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["account", "files"], mode);
    const account = tx.objectStore("account");
    const files = tx.objectStore("files");
    const owner = account.get("owner");
    let result;
    owner.onsuccess = () => {
      try {
        result = action(owner.result, files, account);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    };
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(tx.error || new Error("Offline storage unavailable"));
  });
}

export async function setOfflineAccount(email) {
  let changed = false;
  const ids = await transaction("readwrite", (owner, files, account) => {
    if (owner !== email || !email) {
      changed = Boolean(owner && owner !== email);
      files.clear();
      account.clear();
      if (email) account.put(email, "owner");
    } else {
      // A closed tab can leave an unpublished large download behind.
      const pending = account.openCursor(IDBKeyRange.bound("pending:", "pending;"));
      pending.onsuccess = () => {
        const cursor = pending.result;
        if (!cursor) return;
        if (Date.now() - cursor.value > 86400000) {
          account.delete(chunkRange(cursor.key.slice(8)));
          cursor.delete();
        }
        cursor.continue();
      };
    }
    return files.getAllKeys();
  });
  if (changed) notifyAccountChange();
  return ids;
}

// Other tabs may still hold usable blob URLs after IndexedDB has been cleared.
const sessionKey = "little-moments-account-change";
function changeStamp() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return crypto.getRandomValues(new Uint32Array(4)).join("-");
}
function sessionStamp() {
  try { return localStorage.getItem(sessionKey); } catch { return null; }
}
let stamp = sessionStamp();
const channel = typeof window !== "undefined" && window.BroadcastChannel
  ? new BroadcastChannel(sessionKey) : null;
export function notifyAccountChange() {
  stamp = changeStamp();
  try { localStorage.setItem(sessionKey, stamp); }
  catch { channel?.postMessage(stamp); }
}
export function onAccountChange(reset) {
  const check = () => {
    const current = sessionStamp();
    if (current === stamp) return;
    stamp = current;
    reset();
  };
  window.addEventListener("storage", event => {
    if (!event.key || event.key === sessionKey) check();
  });
  window.addEventListener("pageshow", check);
  channel?.addEventListener("message", reset);
}

// Keep the index separate from media so even WebKit buffer-backed originals
// stay on disk while browsing. Rebuild legacy entries one at a time.
function indexFile(account, row, poster) {
  const { original, originalType, preview, previewType, ...card } = row;
  account.put(card, "card:" + card.id);
  if (poster) account.put({ data: poster, type: previewType }, "poster:" + card.id);
  else account.delete("poster:" + card.id);
  return card;
}

export function savedFiles() {
  return transaction("readwrite", (owner, files, account) => {
    const result = { result: [] };
    if (!owner) return result;
    const keys = files.getAllKeys();
    const cards = account.getAll(IDBKeyRange.bound("card:", "card;"));
    cards.onsuccess = () => {
      const missing = new Set(keys.result);
      for (const card of cards.result) {
        if (card.owner === owner && missing.delete(card.id)) result.result.push(card);
      }
      const ids = missing.values();
      function next() {
        const id = ids.next().value;
        if (id === undefined) return;
        const request = files.get(id);
        request.onsuccess = () => {
          const row = request.result;
          if (row?.owner === owner) {
            const size = row.preview?.size ?? row.preview?.byteLength;
            result.result.push(indexFile(account, row, size <= 512 * 1024 ? row.preview : null));
          }
          next();
        };
      }
      next();
    };
    return result;
  });
}

const chunkBytes = 4 * 1024 * 1024;

function chunkRange(token) {
  return IDBKeyRange.bound([token, 0], [token, Number.MAX_SAFE_INTEGER]);
}

export async function savedBlob(item, poster = false) {
  const row = await transaction("readonly", (owner, files, account) => {
    if (!owner || owner !== item.owner) return;
    if (poster) return account.get("poster:" + item.id);
    return files.get(item.id);
  });
  if (!poster && row?.chunks) {
    // Build a file from small Blob parts without a file-sized JS buffer.
    const parts = [];
    await transaction("readonly", (owner, files, account) => {
      if (owner !== item.owner) return;
      const request = account.openCursor(chunkRange(row.chunks));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        parts.push(new Blob([cursor.value]));
        cursor.continue();
      };
    });
    const file = new Blob(parts, { type: row.originalType });
    return file.size === row.length ? file : null;
  }
  const bytes = poster ? row?.data : row?.original;
  if (!bytes) return null;
  return bytes instanceof Blob ? bytes : new Blob([bytes], { type: poster ? row.type : row.originalType });
}

function clearChunks(account, id) {
  const request = account.get("card:" + id);
  request.onsuccess = () => {
    if (request.result?.chunks) account.delete(chunkRange(request.result.chunks));
  };
}

const filesKey = "little-moments-offline-removal"; // Keep compatibility with earlier windows.
const changes = typeof window !== "undefined" && window.BroadcastChannel
  ? new BroadcastChannel(filesKey) : null;
let filesStamp;
function notifySavedChange() {
  // Publish only after the transaction commits. Keep filenames and accounts private.
  filesStamp = changeStamp();
  try { localStorage.setItem(filesKey, filesStamp); }
  catch { changes?.postMessage("changed"); }
}

export function onSavedChange(refresh) {
  const check = () => {
    let current;
    try { current = localStorage.getItem(filesKey); } catch { return; }
    if (filesStamp !== undefined && current !== filesStamp) refresh();
    filesStamp = current;
  };
  check();
  window.addEventListener("storage", event => {
    if (event.key === filesKey) check();
  });
  window.addEventListener("pageshow", check);
  changes?.addEventListener("message", refresh);
}

export function savedKeys(email) {
  return transaction("readonly", (owner, files) => owner === email ? files.getAllKeys() : undefined);
}

export async function removeSaved(id, email) {
  await transaction("readwrite", (owner, files, account) => {
    if (!owner || owner !== email) throw new Error("Account changed");
    clearChunks(account, id);
    files.delete(id);
    account.delete("card:" + id);
    account.delete("poster:" + id);
  });
  notifySavedChange();
}

export async function saveOriginal(photo, email, signal) {
  const base = encodeURIComponent(photo.id);
  const options = { signal, cache: "no-store", headers: { "X-Offline-Account": encodeURIComponent(email) } };
  const response = await fetch("/api/media/" + base, options);
  if (response.status !== 200 || !/^(image|video)\//i.test(response.headers.get("content-type"))) {
    throw new Error("Original unavailable");
  }
  const original = await response.blob();
  if (!original.size || (Number(photo.sizeBytes) > 0 && original.size !== Number(photo.sizeBytes))) {
    throw new Error("Incomplete download");
  }
  let preview;
  try {
    const result = await fetch("/api/thumbnail/" + base, options);
    if (result.ok && result.headers.get("content-type")?.startsWith("image/")) {
      const poster = await result.blob();
      if (poster.size <= 512 * 1024) preview = poster;
    }
  } catch {
    // The original is usable even when Drive has no poster.
  }
  if (signal.aborted) throw new DOMException("Save canceled", "AbortError");
  // Some WebKit stores stall on Blob writes. Keep binary writes bounded and
  // publish the index only after every part has been stored successfully.
  const poster = await preview?.arrayBuffer();
  const checkedWrite = action => transaction("readwrite", (owner, files, account) => {
    if (signal.aborted) throw new DOMException("Save canceled", "AbortError");
    if (!owner || owner !== email) throw new Error("Account changed");
    action(files, account);
  });
  const row = { ...photo, owner: email, originalType: original.type };
  try {
    if (original.size <= chunkBytes) row.original = await original.arrayBuffer();
    else {
      row.chunks = changeStamp();
      row.length = original.size;
      for (let offset = 0; offset < original.size; offset += chunkBytes) {
        const bytes = await original.slice(offset, offset + chunkBytes).arrayBuffer();
        await checkedWrite((files, account) => {
          account.put(Date.now(), "pending:" + row.chunks);
          account.put(bytes, [row.chunks, offset]);
        });
      }
    }
    await checkedWrite((files, account) => {
      clearChunks(account, photo.id);
      if (row.chunks) account.delete("pending:" + row.chunks);
      indexFile(account, { ...row, previewType: preview?.type }, poster);
      files.put(row);
    });
  } catch (error) {
    if (row.chunks) await transaction("readwrite", (owner, files, account) => {
      if (owner !== email) return;
      account.delete(chunkRange(row.chunks));
      account.delete("pending:" + row.chunks);
    }).catch(() => {});
    throw error;
  }
  notifySavedChange();
}
