// Explicitly saved originals are separate from the disposable thumbnail cache.
let database;
function openDatabase() {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("little-moments-offline", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("account");
      request.result.createObjectStore("files", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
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
      if (email) account.put(email, "owner");
      else account.clear();
    }
    return files.getAllKeys();
  });
  if (changed) notifyAccountChange();
  return ids;
}

// Other tabs may still hold usable blob URLs after IndexedDB has been cleared.
const sessionKey = "little-moments-account-change";
function sessionStamp() {
  try { return localStorage.getItem(sessionKey); } catch { return null; }
}
let stamp = sessionStamp();
const channel = typeof window !== "undefined" && window.BroadcastChannel
  ? new BroadcastChannel(sessionKey) : null;
export function notifyAccountChange() {
  stamp = crypto.randomUUID();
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

export function savedFiles() {
  return transaction("readonly", (owner, files) => owner ? files.getAll() : undefined)
    .then(rows => rows || []);
}

const filesKey = "little-moments-offline-removal"; // Keep compatibility with earlier windows.
const changes = typeof window !== "undefined" && window.BroadcastChannel
  ? new BroadcastChannel(filesKey) : null;
let filesStamp;
function notifySavedChange() {
  // Publish only after the transaction commits. Keep filenames and accounts private.
  filesStamp = crypto.randomUUID();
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
  await transaction("readwrite", (owner, files) => {
    if (!owner || owner !== email) throw new Error("Account changed");
    files.delete(id);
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
    const result = await fetch("/api/thumbnail/" + base + "?preview=full", options);
    if (result.ok && result.headers.get("content-type")?.startsWith("image/")) {
      preview = await result.blob();
    }
  } catch {
    // The original is usable even when Drive has no poster.
  }
  signal.throwIfAborted();
  await transaction("readwrite", (owner, files) => {
    signal.throwIfAborted();
    if (!owner || owner !== email) throw new Error("Account changed");
    files.put({ ...photo, owner, original, preview });
  });
  notifySavedChange();
}
