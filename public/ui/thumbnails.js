// At most 1,000 small previews, with a combined payload of at most 100 MB.
const MAX_BYTES = 100_000;
const MAX_ITEMS = 1000;
let database;
let generation = 0;

async function store(mode, action) {
  try {
    if (!database) database = new Promise((resolve, reject) => {
      const request = indexedDB.open("little-moments-thumbnails", 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("images").createIndex("recent", "time");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => { database = undefined; reject(request.error); };
    });
    const db = await database;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("images", mode);
      const result = action(tx.objectStore("images"));
      tx.oncomplete = () => resolve(result?.result);
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    // Private browsing, quota limits and disabled storage must not block viewing.
    return null;
  }
}

export function clearThumbnails() {
  generation++;
  return store("readwrite", images => images.clear());
}

async function save(key, blob) {
  const version = generation;
  let bytes;
  try { bytes = await blob.arrayBuffer(); } catch { return; }
  if (version !== generation) return;
  return store("readwrite", images => {
    if (version !== generation) return;
    images.put({ bytes, type: blob.type, time: Date.now() }, key);
    const count = images.count();
    count.onsuccess = () => {
      let excess = count.result - MAX_ITEMS;
      if (excess <= 0) return;
      const oldest = images.index("recent").openKeyCursor();
      oldest.onsuccess = () => {
        const cursor = oldest.result;
        if (!cursor) return;
        images.delete(cursor.primaryKey);
        if (--excess > 0) cursor.continue();
      };
    };
  });
}

export function dwellTimer(commit) {
  let timer;
  return (visible, unobstructed = true) => {
    if (!visible || !unobstructed) {
      clearTimeout(timer);
      timer = undefined;
    } else if (timer === undefined) {
      timer = setTimeout(commit, 3000);
    }
  };
}

export function watchThumbnails(root, email, profile) {
  const images = root.querySelectorAll(".photo-thumbnail");
  if (!email || !window.IntersectionObserver) {
    for (const image of images) {
      image.loading = "lazy";
      image.src = image.dataset.src;
    }
    return () => {};
  }
  const controller = new AbortController();
  const { signal } = controller;
  const urls = [];
  const visible = new Set();
  const timers = new Map();
  const unobstructed = () => !document.hidden &&
    !document.querySelector(".lightbox, .admin-overlay:not([hidden]), dialog[open], .hover-player-active");
  function update() {
    const active = unobstructed();
    if (active) drain();
    for (const [image, timer] of timers) timer(visible.has(image), active);
  }

  async function load(image) {
    const path = image.dataset.src;
    const version = new URL(path, location.href).searchParams.get("v");
    if (!version) {
      image.src = path;
      return;
    }
    const key = [email, path];
    const cached = await store("readonly", images => images.get(key));
    if (signal.aborted) return;
    const headers = { "X-Gallery-Account": encodeURIComponent(email) };
    if (cached) headers["X-Thumbnail-Version"] = version;
    const response = await fetch(path, { headers, signal, cache: "no-store" });
    const verified = response.headers.get("X-Thumbnail-Version") === version;
    let blob;
    if (response.status === 204 && verified && cached) blob = cached.blob || new Blob([cached.bytes], { type: cached.type });
    else if (response.status === 200) blob = await response.blob();
    else {
      if (response.status === 401 || response.status === 403) clearThumbnails();
      if (!signal.aborted) image.dispatchEvent(new Event("error"));
      return;
    }
    if (signal.aborted) return;
    const url = URL.createObjectURL(blob);
    urls.push(url);
    if (response.status === 200 && verified && blob.size <= MAX_BYTES && blob.type.startsWith("image/")) {
      image.addEventListener("load", () => {
        let started;
        const dwell = dwellTimer(() => {
          if (started === generation && !signal.aborted && image.isConnected && visible.has(image) && unobstructed()) {
            save(key, blob);
            timers.delete(image);
          }
        });
        const timer = (inView, active) => {
          if (!inView || !active) started = undefined;
          else if (started === undefined) started = generation;
          dwell(inView, active);
        };
        timers.set(image, timer);
        timer(visible.has(image), unobstructed());
      }, { once: true, signal });
    }
    image.src = url;
  }

  // Skip thumbnails that scroll past while other requests are in flight.
  // Each actual request still verifies the account and Drive membership.
  const queued = new Set();
  const limit = profile.concurrency;
  let loading = 0;
  function drain() {
    if (!queued.size || !unobstructed()) return;
    while (!signal.aborted && loading < limit && queued.size) {
      const image = queued.values().next().value;
      queued.delete(image);
      loader.unobserve(image);
      loading++;
      load(image).catch(() => {
        if (!signal.aborted) image.dispatchEvent(new Event("error"));
      }).finally(() => {
        loading--;
        drain();
      });
    }
  }
  const loader = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) queued.add(target);
      else queued.delete(target);
    }
    drain();
  }, { rootMargin: profile.margin + "px" });
  const visibility = new IntersectionObserver(entries => {
    for (const { target, intersectionRatio } of entries) {
      if (intersectionRatio >= 0.5) visible.add(target);
      else visible.delete(target);
    }
    update();
  }, { threshold: 0.5 });
  for (const image of images) {
    loader.observe(image);
    visibility.observe(image);
  }
  const overlays = new MutationObserver(update);
  overlays.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "class", "hidden"] });
  document.addEventListener("visibilitychange", update, { signal });
  return () => {
    controller.abort();
    overlays.disconnect();
    loader.disconnect();
    queued.clear();
    visibility.disconnect();
    for (const timer of timers.values()) timer(false);
    timers.clear();
    for (const url of urls) URL.revokeObjectURL(url);
    urls.length = 0;
  };
}
