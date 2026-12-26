import { validateUploadBatch } from "./upload-validation.js";
import { watchThumbnails, clearThumbnails } from "./thumbnails.js";
import { setOfflineAccount, savedFiles, savedKeys, saveOriginal, removeSaved, onSavedChange, onAccountChange, notifyAccountChange } from "./offline.js";

import {
  formatFileSize,
  formatTimelineDate,
  mediaTimelineDate,
  sortPhotosByMediaDate,
  timelineDayKey,
  timelineMonthKey
} from "./timeline-dates.js";
let stopThumbnails = () => {};

const app = document.querySelector("#app");
const installed = matchMedia("(display-mode: standalone), (display-mode: minimal-ui)").matches || navigator.standalone;
let offlineView = false;
let savedIds = new Set();
const pendingSaves = new Map();
function cancelSaves() {
  for (const controller of pendingSaves.values()) controller.abort();
  pendingSaves.clear();
}
let offlineRevision = 0;
let returnOnline = false;
let lastViewed = null;
const localUrls = new Set();

function releaseSavedUrls() {
  for (const url of localUrls) URL.revokeObjectURL(url);
  localUrls.clear();
}

function localUrl(blob) {
  const url = URL.createObjectURL(blob);
  localUrls.add(url);
  return url;
}

async function showSaved() {
  returnOnline = false;
  lastViewed = null;
  cancelSaves();
  ++offlineRevision;
  offlineView = true;
  galleryRequest?.abort();
  stopThumbnails();
  closeActivePreview?.();
  document.querySelector("#close-lightbox")?.click();
  document.querySelectorAll(".admin-overlay").forEach(panel => panel.remove());
  releaseSavedUrls();
  galleryUser = null;
  endWebsiteVisit();
  visiblePhotos = photos = [];
  pageStart = 0;
  page = { newer: null, older: null };
  app.innerHTML = `<main class="shell"><header class="topbar">
    <div class="brand-lockup"><span class="brand-mark" aria-hidden="true"></span>
      <div class="brand">Saved offline</div></div>
    <button class="btn" id="reconnect">Back to gallery</button></header>
    <p class="subtle" id="moment-count">Opening saved files…</p>
    <p class="subtle">These copies are available to anyone using this app on this device. Signing out clears them.</p>
    <div id="gallery-content"></div></main>`;
  document.querySelector("#reconnect").onclick = () => {
    if (!navigator.onLine) showGalleryToast("Connect to the internet to open the full gallery.");
    else location.reload();
  };
  return refreshSaved();
}

let savedRead = 0;
async function refreshSaved() {
  const read = ++savedRead;
  const revision = offlineRevision;
  let rows;
  try {
    rows = await savedFiles();
  } catch {
    if (revision !== offlineRevision || read !== savedRead) return;
    document.querySelector("#close-lightbox")?.click();
    releaseSavedUrls();
    visiblePhotos = photos = [];
    document.querySelector("#gallery-content").replaceChildren();
    document.querySelector("#moment-count").textContent = "Could not open device storage.";
    return;
  }
  if (revision !== offlineRevision || read !== savedRead) return;
  const previous = new Map(photos.map(item => [item.id, item]));
  const current = document.querySelector(".lightbox") && visiblePhotos[currentIndex];
  photos = sortPhotosByMediaDate(rows).map(({ original, preview, ...item }) => {
    const existing = previous.get(item.id);
    if (existing && existing.owner === item.owner && existing.modifiedTime === item.modifiedTime) {
      previous.delete(item.id);
      return existing;
    }
    return { ...item, localOriginal: localUrl(original), localPreview: preview && localUrl(preview) };
  });
  if (current) {
    const index = photos.indexOf(current);
    if (index < 0) document.querySelector("#close-lightbox")?.click();
    else {
      currentIndex = index;
      document.querySelector(".lightbox-top > span").textContent = `${index + 1} of ${photos.length}`;
    }
  }
  visiblePhotos = photos;
  for (const item of previous.values()) {
    for (const url of [item.localOriginal, item.localPreview]) {
      if (localUrls.delete(url)) URL.revokeObjectURL(url);
    }
  }
  savedIds = new Set(photos.map(item => item.id));
  library = { matched: photos.length, total: photos.length, months: [] };
  renderTimelineContent();
  if (!photos.length) document.querySelector("#gallery-content").innerHTML =
    '<div class="empty">No offline files yet. When connected, open a photo or video and tap Offline to save it here.</div>';
}
const SYNC_PERIOD_MS = 2 * 60 * 60 * 1000;
const IST_OFFSET_MS = 330 * 60 * 1000;
const SYNC_GRACE_MS = 60 * 1000;
let photos = [];
let visiblePhotos = [];
let dateFilterType = "all";
const collapsedDates = new Set();
const dateFilterValues = { month: "", year: "" };
let mediaFilterType = "all";
let currentIndex = 0;
let galleryRequest = null;
let library = { total: 0, matched: 0, months: [], sizeBytes: 0 };
let page = { newer: null, older: null };
let pageStart = 0;
let displayedFilters = null;
let lastGalleryLoadAt = 0;
let galleryRefreshError = "";
let galleryUser = null;
let pendingAccessRequestCount = 0;
let uploadNotices = [];
let analyticsSessionId = null;
let analyticsHeartbeat = null;
const mediaRotations = new Map();

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}

function formatVisitDuration(totalSeconds) {
  const seconds = Math.max(0, Number(totalSeconds) || 0);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${remainingSeconds}s`;
  return `${remainingSeconds}s`;
}

let lastVisitTick = null;
let visibleMilliseconds = 0;
function activeSeconds(pause) {
  const now = performance.now();
  if (lastVisitTick !== null) visibleMilliseconds += now - lastVisitTick;
  lastVisitTick = pause ? null : now;
  return Math.floor(visibleMilliseconds / 1000);
}
async function pulseWebsiteVisit(flush = false) {
  if (!analyticsSessionId || (!flush && document.visibilityState !== "visible")) return;
  const elapsed = activeSeconds(flush);
  try {
    await api("/api/analytics/pulse", {
      method: "POST",
      keepalive: flush,
      body: JSON.stringify({ sessionId: analyticsSessionId, elapsed })
    });
  } catch (error) {
    if (error.status === 401 && galleryUser) renderLogin("Please sign in again.");
    console.warn("Could not record website activity", error);
  }
}

let startingVisit = false;
async function startWebsiteVisit() {
  if (startingVisit || analyticsSessionId || !galleryUser || document.visibilityState !== "visible") return;
  startingVisit = true;
  try {
    const result = await api("/api/analytics/start", { method: "POST", body: "{}" });
    analyticsSessionId = result.sessionId;
    visibleMilliseconds = 0;
    lastVisitTick = document.hidden ? null : performance.now();
    if (!galleryUser) return endWebsiteVisit();
    analyticsHeartbeat = setInterval(pulseWebsiteVisit, 10000);
  } catch (error) {
    console.warn("Could not start website activity tracking", error);
  } finally {
    startingVisit = false;
  }
}

async function endWebsiteVisit() {
  if (!analyticsSessionId) return;
  const sessionId = analyticsSessionId;
  analyticsSessionId = null;
  if (analyticsHeartbeat) clearInterval(analyticsHeartbeat);
  analyticsHeartbeat = null;
  try {
    await api("/api/analytics/end", {
      method: "POST",
      body: JSON.stringify({ sessionId, elapsed: activeSeconds(true) }),
      keepalive: true
    });
  } catch (error) {
    console.warn("Could not end website activity tracking", error);
  }
}
async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body && !(options.body instanceof FormData) ? { "content-type": "application/json" } : {}),
      ...(options.headers || {})
    }
  });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try { message = (await response.json()).error || message; } catch {}
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return response.json();
}
function renderLogin(message = "", showAccessRequest = false, clearSaved = true) {
  returnOnline = false;
  lastViewed = null;
  cancelSaves();
  ++offlineRevision;
  offlineView = false;
  releaseSavedUrls();
  if (clearSaved) setOfflineAccount(null).catch(() => {});
  savedIds.clear();
  stopThumbnails();
  clearThumbnails();
  galleryUser = null;
  galleryRequest?.abort();
  clearInterval(analyticsHeartbeat);
  analyticsHeartbeat = analyticsSessionId = null;
  document.querySelector("#close-lightbox")?.click();
  document.querySelectorAll(".admin-overlay").forEach(overlay => overlay.remove());
  closeActivePreview?.();
  photos = [];
  visiblePhotos = [];
  uploadNotices = [];
  pendingAccessRequestCount = 0;
  mediaRotations.clear();
  collapsedDates.clear();
  library = { total: 0, matched: 0, months: [], sizeBytes: 0 };
  page = { newer: null, older: null };
  pageStart = 0;
  displayedFilters = null;
  const requestedEmail = history.state?.accessEmail || "";
  const requestSent = history.state?.requestSent === true;
  app.innerHTML = `
    <main class="login-wrap">
      <section class="login-panel">
        <div class="login-story">
          <div class="brand-lockup">
            <span class="brand-mark" aria-hidden="true"></span>
            <span class="brand">Little Moments</span>
          </div>
          <h1>Your private<br />family album</h1>
          <p class="login-intro">Little Moments brings your family’s photos and videos together in one shared album on Google Drive. Add your own pictures or catch up on what everyone else has shared.</p>
        </div>
        <section class="login-card">
          ${showAccessRequest ? `
            <p class="eyebrow">ACCESS REQUEST</p>
            <h2>${requestSent ? "Request sent" : "Request access"}</h2>
            <p class="login-hint">${requestSent
              ? "Your request is awaiting review. Once approved, sign in again with the same Google account."
              : `Signed in as ${escapeHtml(requestedEmail)}. Request approval from the administrators.`}</p>
          ` : `
            <h2>Sign in</h2>
            <p class="login-hint">Use your approved Gmail account. If you’re new here, continue with Google to request access from an album administrator.</p>
            <a class="primary google-signin" href="/auth/google">Continue with Google <span aria-hidden="true">→</span></a>
          `}
          ${showAccessRequest && !requestSent ? `
            <form class="access-request-form" id="access-request-form">
              <input type="hidden" name="email" value="${escapeHtml(requestedEmail)}" />
              <button class="primary" type="submit">Request access</button>
            </form>
          ` : ""}
          ${showAccessRequest ? `
            <a class="btn switch-account" href="/auth/google">Choose a Google account</a>
            <a class="back-signin" href="/">Back to sign in</a>
          ` : ""}
          <div class="status" role="alert">${escapeHtml(message)}</div>
          <button class="btn" type="button" data-install>Install App</button>
        </section>
        <section class="album-features" aria-label="Album features">
          <div>
            <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18M7 14h2m3 0h2m-7 3h2"/></svg>
            <h2>Browse the timeline</h2>
            <p>Jump to a month or year, filter photos and videos, and mark your favorites to find them again.</p>
          </div>
          <div>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 16V3m-5 5 5-5 5 5M3 14v4a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-4"/></svg>
            <h2>Share with family</h2>
            <p>Upload photos and videos from your phone or computer. Download the originals whenever you want a copy.</p>
          </div>
          <div>
            <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="5" y="2" width="14" height="20" rx="3"/><path d="m9 11 2 2 4-5m-4 10h2"/></svg>
            <h2>View offline</h2>
            <p>In the installed app, tap <strong>Offline</strong> on a photo or video to save it on this device. Signing out clears saved copies.</p>
          </div>
        </section>
      </section>
    </main>`;
  app.querySelector(".back-signin")?.addEventListener("click", event => {
    event.preventDefault();
    history.replaceState(null, "", "/");
    renderLogin();
    app.querySelector(".google-signin").focus();
  });
  app.querySelector("#access-request-form")?.addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
    const email = new FormData(form).get("email");
    submit.disabled = true;
    try {
      await api("/api/access-request", { method: "POST", body: JSON.stringify({ email }) });
      if (!form.isConnected) return;
      history.replaceState({ requestSent: true }, "", "/");
      renderLogin("", true);
    } catch (error) {
      submit.disabled = false;
      const status = app.querySelector(".status");
      if (status) status.textContent = error.message;
    }
  });
}
function groupByMonth(items) {
  const groups = new Map();
  for (const photo of items) {
    const key = timelineMonthKey(mediaTimelineDate(photo));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(photo);
  }
  return [...groups.entries()].sort(([a], [b]) => {
    if (a === "unknown") return 1;
    if (b === "unknown") return -1;
    return b.localeCompare(a);
  });
}
function monthLabel(key) {
  if (key === "unknown") return "Date unknown";
  const [year, month] = key.split("-").map(Number);
  return formatTimelineDate(new Date(Date.UTC(year, month - 1, 15, 12)), { month:"long", year:"numeric" });
}
function dateLabel(value) {
  if (!value) return "Date unknown";
  return formatTimelineDate(value, { weekday:"short", month:"short", day:"numeric", year:"numeric" });
}
function dateTimeLabel(value) {
  if (!value) return "Time unknown";
  return formatTimelineDate(value, {
    weekday:"short",
    month:"short",
    day:"numeric",
    year:"numeric",
    hour:"numeric",
    minute:"2-digit"
  });
}
function photoTimeLabel(photo) {
  const date = mediaTimelineDate(photo);
  if (!date) return "Date unknown";
  if (photo.captureDateSource === "filename") return "Date only";
  return formatTimelineDate(date, { hour:"numeric", minute:"2-digit" });
}
function photoDateTimeLabel(photo) {
  const date = mediaTimelineDate(photo);
  if (!date) return "Date and time unknown";
  if (photo.captureDateSource === "filename") {
    return `${dateLabel(date)} · date only (from filename)`;
  }
  if (photo.captureDateSource === "camera-filename") return `${dateTimeLabel(date)} · from filename`;
  if (["drive-created", "unknown"].includes(photo.captureDateSource)) {
    return `${dateTimeLabel(date)} · Drive date${photo.needsEmbeddedDate ? " (checking capture date)" : ""}`;
  }
  return dateTimeLabel(date);
}
function dayKey(photo) {
  return timelineDayKey(mediaTimelineDate(photo));
}
function mediaUrl(photo, thumbnail = false, download = false) {
  if (photo.localOriginal) return thumbnail ? photo.localPreview || photo.localOriginal : photo.localOriginal;
  const version = download ? "?download=1" : thumbnail && photo.modifiedTime ? `?v=${encodeURIComponent(photo.modifiedTime)}` : "";
  return `/api/${thumbnail ? "thumbnail" : "media"}/${encodeURIComponent(photo.id)}${version}`;
}
function dateFilterMarkup() {
  const months = [...library.months];
  const years = [...new Set(months.map(month => month.slice(0, 4)))];
  // A capture-date correction can move the last item out of the selected period.
  // Keep the active query visible even when its result is now empty.
  for (const [type, options] of [["month", months], ["year", years]]) {
    const selected = dateFilterValues[type];
    if (!selected || options.includes(selected)) continue;
    if (type === dateFilterType) options.unshift(selected);
    else dateFilterValues[type] = "";
  }

  return `<div class="date-filter" role="group" aria-label="Filter by date">
    <label for="date-filter-type">Filter by</label>
    <select id="date-filter-type">
      <option value="all"${dateFilterType === "all" ? " selected" : ""}>All dates</option>
      <option value="month"${dateFilterType === "month" ? " selected" : ""}>Month</option>
      <option value="year"${dateFilterType === "year" ? " selected" : ""}>Year</option>
    </select>
    <label class="date-filter-control" for="date-filter-month"${dateFilterType === "month" ? "" : " hidden"}>
      <span>Month</span>
      <select id="date-filter-month">
        <option value="">Choose month</option>
        ${months.map(month => `<option value="${escapeHtml(month)}"${dateFilterValues.month === month ? " selected" : ""}>${escapeHtml(monthLabel(month))}</option>`).join("")}
      </select>
    </label>
    <label class="date-filter-control" for="date-filter-year"${dateFilterType === "year" ? "" : " hidden"}>
      <span>Year</span>
      <select id="date-filter-year">
        <option value="">Choose year</option>
        ${years.map(year => `<option value="${escapeHtml(year)}"${dateFilterValues.year === year ? " selected" : ""}>${escapeHtml(year)}</option>`).join("")}
      </select>
    </label>
  </div>`;
}
function mediaFilterMarkup() {
  return `<div class="media-filter" role="group" aria-label="Filter by media type">
    <button class="media-filter-option" type="button" data-media-filter="all"${mediaFilterType === "all" ? ' aria-pressed="true"' : ' aria-pressed="false"'}>All</button>
    <button class="media-filter-option" type="button" data-media-filter="photo"${mediaFilterType === "photo" ? ' aria-pressed="true"' : ' aria-pressed="false"'}>Photos</button>
    <button class="media-filter-option" type="button" data-media-filter="video"${mediaFilterType === "video" ? ' aria-pressed="true"' : ' aria-pressed="false"'}>Video</button>
    <button class="media-filter-option" type="button" data-media-filter="favorite"${mediaFilterType === "favorite" ? ' aria-pressed="true"' : ' aria-pressed="false"'}>Favorites</button>
  </div>`;
}
let closeActivePreview = null;
document.addEventListener("click", () => closeActivePreview?.());
document.addEventListener("keydown", event => {
  if (event.key === "Escape") closeActivePreview?.();
});
document.addEventListener("error", event => {
  const image = event.target;
  if (!image.matches?.(".photo-thumbnail")) return;
  const placeholder = document.createElement("span");
  placeholder.className = "thumbnail-placeholder";
  placeholder.textContent = image.closest(".has-hover-player") ? "Video" : "View";
  image.replaceWith(placeholder);
}, true);

function releaseMedia(element) {
  if (!element) return;
  if (element.tagName === "VIDEO") {
    element.pause();
    element.removeAttribute("poster");
    element.removeAttribute("src");
    element.load();
  } else {
    element.removeAttribute("src");
  }
}

function dateGroup(level, key, label, count, content) {
  const month = level === "month";
  const heading = month ? "h2" : "h3";
  const id = `${level}-${key}`;
  const expanded = !collapsedDates.has(id);
  return `<section class="${month ? "month" : "day-group"}">
    <${heading}><button class="date-toggle" type="button" aria-expanded="${expanded}" aria-controls="${id}">
      <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
      ${escapeHtml(label)} <span class="date-count" title="Items on this page">${count.toLocaleString()}</span>
    </button></${heading}>
    <div id="${id}" class="date-content"${expanded ? "" : " hidden"}>${content}</div>
  </section>`;
}

const offlineIcons = {
  save: "M7 18H6a5 5 0 0 1-.3-10 6.6 6.6 0 0 1 12.9 1.4A4.4 4.4 0 0 1 18 18h-1M12 10v11m-4-4 4 4 4-4",
  saved: "M7 19H6A5 5 0 0 1 5.7 9a6.6 6.6 0 0 1 12.9 1A4.5 4.5 0 0 1 18 19H7M8 13l3 3 5-6",
  busy: "M21 12a9 9 0 1 1-9-9"
};

function updateOfflineControl(button) {
  const id = button.dataset.offlineId;
  const saved = savedIds.has(id);
  const busy = pendingSaves.has(id);
  const state = busy ? "busy" : saved ? "saved" : "save";
  const label = busy ? (saved ? "Removing…" : "Saving…") : saved ? "Remove offline" : "Offline";
  button.disabled = busy;
  button.setAttribute("aria-busy", String(busy));
  button.dataset.state = state;
  if (button.id === "offline-media") {
    button.textContent = label;
  } else {
    button.title = busy ? label : saved ? "Remove offline copy" : "Save offline";
    button.setAttribute("aria-label", button.title + " — " + button.dataset.name);
    button.querySelector("path").setAttribute("d", offlineIcons[state]);
  }
}

function refreshOfflineControls(id) {
  const selector = id ? `[data-offline-id="${CSS.escape(id)}"]` : "[data-offline-id]";
  document.querySelectorAll(selector).forEach(updateOfflineControl);
}

function bindOfflineControl(button, photo) {
  button.dataset.offlineId = photo.id;
  button.dataset.name = photo.name;
  updateOfflineControl(button);
  button.onclick = () => toggleOffline(photo);
}

async function toggleOffline(photo) {
  if (pendingSaves.has(photo.id)) return;
  const transfer = new AbortController();
  pendingSaves.set(photo.id, transfer);
  refreshOfflineControls(photo.id);
  try {
    if (savedIds.has(photo.id)) {
      await removeSaved(photo.id, offlineView ? photo.owner : galleryUser.email);
      if (transfer.signal.aborted) return;
      savedIds.delete(photo.id);
      if (offlineView) return refreshSaved();
      showGalleryToast("Removed from this device. The Drive original is unchanged.");
    } else {
      await saveOriginal(photo, galleryUser.email, transfer.signal);
      if (transfer.signal.aborted) return;
      savedIds.add(photo.id);
      showGalleryToast("Saved offline. Anyone using this app on this device can view it until you sign out.");
    }
  } catch (error) {
    if (!transfer.signal.aborted) showGalleryToast(error.name === "QuotaExceededError"
      ? "Device storage is full. Remove some offline files first."
      : "Could not update offline files. Check your connection and device storage.");
  } finally {
    if (pendingSaves.get(photo.id) === transfer) pendingSaves.delete(photo.id);
    refreshOfflineControls(photo.id);
  }
}

function renderTimelineContent() {
  stopThumbnails();
  closeActivePreview?.();
  const filteredPhotos = photos;
  const photoIndexById = new Map(filteredPhotos.map((photo, index) => [photo.id, index]));
  const groups = groupByMonth(filteredPhotos);
  let thumbnailIndex = 0;
  const monthsHtml = groups.map(([key, monthPhotos]) => {
    const days = new Map();
    for (const p of monthPhotos) {
      const day = dayKey(p);
      if (!days.has(day)) days.set(day, []);
      days.get(day).push(p);
    }
    const dayHtml = [...days.entries()].sort((a,b) => b[0].localeCompare(a[0])).map(([day, dayPhotos]) => {
      const grid = `<div class="grid">${dayPhotos.map(p => {
          const index = photoIndexById.get(p.id);
          const prioritize = thumbnailIndex++ < 4;
          const isVideo = p.mimeType.startsWith("video/");
          return `<div class="photo-card${isVideo ? " has-hover-player" : ""}" data-photo-id="${escapeHtml(p.id)}">
            <div class="photo-visual">
              <button class="photo" data-index="${index}" aria-label="Open ${escapeHtml(p.name)}">
                <span class="thumb-wrap">
                  <img class="photo-thumbnail" data-src="${mediaUrl(p, true)}" alt="" decoding="async" fetchpriority="${prioritize ? "high" : "auto"}" />
                </span>
              </button>
              ${isVideo ? `<button class="hover-preview-button" type="button" aria-label="Preview ${escapeHtml(p.name)}">▶ Preview</button>
                <span class="hover-player-popup"><button class="hover-player-close" type="button" aria-label="Close preview"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button><video class="hover-video-preview" data-src="${mediaUrl(p)}" playsinline preload="none" data-width="${p.width || 0}" data-height="${p.height || 0}"></video><a class="hover-player-download" href="${mediaUrl(p, false, true)}" download="${escapeHtml(p.name)}" aria-label="Download ${escapeHtml(p.name)}">Download</a></span>` : ""}
              <a class="card-download" href="${mediaUrl(p, false, true)}" download="${escapeHtml(p.name)}" aria-label="Download ${escapeHtml(p.name)}" title="Download"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11m0 0 4-4m-4 4-4-4M5 17v3h14v-3" /></svg></a>
            </div>
            <button class="photo-details" data-index="${index}" aria-label="Open ${escapeHtml(p.name)}">
              <span class="photo-name">${escapeHtml(p.name)}</span>
              <span class="photo-size">${escapeHtml(formatFileSize(p.sizeBytes))}</span>
              <time class="photo-time"${mediaTimelineDate(p) ? ` datetime="${escapeHtml(mediaTimelineDate(p))}"` : ""}>${escapeHtml(photoTimeLabel(p))}</time>
            </button>
          </div>`;
        }).join("")}</div>`;
      if (day === "unknown") return grid;
      return dateGroup("day", day, dateLabel(`${day}T12:00:00+05:30`), dayPhotos.length, grid);
    }).join("");
    return dateGroup("month", key, monthLabel(key), monthPhotos.length, dayHtml);
  }).join("");

  const galleryContent = document.querySelector("#gallery-content");
  if (!galleryContent) return;
  galleryContent.innerHTML = filteredPhotos.length
    ? monthsHtml
    : library.total
      ? '<div class="empty">No photos or videos match these filters.</div>'
      : '<div class="empty">No images or videos were found in the connected Drive folder.</div>';
  if (offlineView) {
    for (const image of galleryContent.querySelectorAll(".photo-thumbnail")) {
      image.loading = "lazy";
      image.src = image.dataset.src;
    }
  } else stopThumbnails = watchThumbnails(galleryContent, galleryUser.email);
  galleryContent.querySelectorAll(".date-toggle").forEach(button => {
    button.onclick = () => {
      const id = button.getAttribute("aria-controls");
      const panel = document.getElementById(id);
      panel.hidden = !panel.hidden;
      button.setAttribute("aria-expanded", String(!panel.hidden));
      if (panel.hidden) collapsedDates.add(id);
      else collapsedDates.delete(id);
    };
  });
  const momentCount = document.querySelector("#moment-count");
  if (momentCount) {
    momentCount.textContent = library.matched > photos.length
      ? `${pageStart + 1}–${pageStart + photos.length} of ${library.matched} moments`
      : `${library.matched} ${library.matched === 1 ? "moment" : "moments"}`;
  }
  document.querySelectorAll(".gallery-pages").forEach(nav => {
    nav.hidden = !page.newer && !page.older;
    for (const button of nav.querySelectorAll("button")) {
      const direction = button.dataset.direction;
      button.disabled = !page[direction];
      button.onclick = () => browsePage(direction);
    }
  });
  galleryContent.querySelectorAll(".photo-card").forEach(card => {
    if (installed) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "card-offline";
      button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path/></svg>';
      bindOfflineControl(button, filteredPhotos[photoIndexById.get(card.dataset.photoId)]);
      card.querySelector(".photo-visual").appendChild(button);
    }
    const preview = card.querySelector(".hover-video-preview");
    if (!preview) return;
    const popup = card.querySelector(".hover-player-popup");
    const previewButton = card.querySelector(".hover-preview-button");
    const closeButton = card.querySelector(".hover-player-close");
    preview.addEventListener("loadedmetadata", () => {
      if (!preview.videoWidth) preview.dispatchEvent(new Event("error"));
    });
    preview.addEventListener("error", () => {
      if (!preview.hasAttribute("src") || !card.classList.contains("hover-player-active")) return;
      closePreview();
      openLightbox(Number(card.querySelector(".photo").dataset.index), filteredPhotos);
    });
    const closePreview = () => {
      card.classList.remove("hover-player-active");
      if (previewButton) previewButton.style.display = "";
      closeActivePreview = null;
      releaseMedia(preview);
    };
    const openPreview = () => {
      closeActivePreview?.();
      closeActivePreview = closePreview;
      const thumbnail = card.querySelector(".photo-thumbnail");
      if (thumbnail?.src) preview.poster = thumbnail.src;
      preview.src = preview.dataset.src;
      card.classList.add("hover-player-active");
      if (previewButton) previewButton.style.display = "none";
      sizeHoverPlayer();
      preview.controls = true;
      preview.onwaiting = () => card.classList.add("video-buffering");
      preview.onplaying = () => card.classList.remove("video-buffering");
      preview.oncanplay = () => card.classList.remove("video-buffering");
      preview.play().catch(error => {
        if (error.name !== "AbortError" && error.name !== "NotAllowedError") {
          console.warn("Could not play the thumbnail preview", error);
        }
      });
    };
    const sizeHoverPlayer = () => {
      if (!popup) return;
      const sourceWidth = Number(preview.dataset.width) || 0;
      const sourceHeight = Number(preview.dataset.height) || 0;
      if (!sourceWidth || !sourceHeight) return;

      const sourceRatio = sourceWidth / sourceHeight;
      const maxWidth = Math.min(window.innerWidth * 0.62, 680);
      const maxHeight = Math.min(window.innerHeight * 0.70, 620);
      let width = sourceRatio >= 1 ? 660 : 404;
      let height = width / sourceRatio;

      if (height > maxHeight) {
        height = maxHeight;
        width = height * sourceRatio;
      }
      width = Math.max(260, Math.min(width, maxWidth));
      height = Math.min(height, maxHeight);
      popup.style.width = `${Math.round(width)}px`;
      popup.style.height = `${Math.round(height)}px`;
    };
    previewButton?.addEventListener("click", event => {
      event.stopPropagation();
      openPreview();
    });
    closeButton?.addEventListener("click", event => {
      event.stopPropagation();
      closePreview();
    });
    popup?.addEventListener("click", event => event.stopPropagation());
    preview.addEventListener("click", event => event.stopPropagation());
  });
  galleryContent.querySelectorAll(".photo, .photo-details").forEach(button => {
    button.addEventListener("click", () => {
      closeActivePreview?.();
      openLightbox(Number(button.dataset.index), filteredPhotos);
    });
  });
}
function renderUploadNotices() {
  const list = document.querySelector("#upload-notices");
  if (!list) return;
  list.replaceChildren();
  for (const notice of uploadNotices) {
    const row = document.createElement("div");
    row.className = "upload-notice";
    const label = document.createElement("span");
    const { email, photos, videos, new_photos: images, new_videos: clips } = notice;
    const counts = [];
    if (images) counts.push(images + (images === 1 ? " photo" : " photos"));
    if (clips) counts.push(clips + (clips === 1 ? " video" : " videos"));
    label.textContent = (notice.display_name || email) + " uploaded " + counts.join(" and ");
    const dismiss = document.createElement("button");
    dismiss.className = "btn";
    dismiss.type = "button";
    dismiss.textContent = "Dismiss";
    dismiss.setAttribute("aria-label", "Dismiss uploads from " + email);
    dismiss.addEventListener("click", async () => {
      dismiss.disabled = true;
      try {
        await api("/api/admin/upload-notices/dismiss", {
          method: "POST", body: JSON.stringify({ email, photos, videos })
        });
        uploadNotices = uploadNotices.filter(item => item !== notice);
        row.remove();
      } catch (error) {
        dismiss.disabled = false;
        showGalleryToast(error.message);
      }
    });
    row.append(label, dismiss);
    list.append(row);
  }
}

function pageControls() {
  return `<nav class="gallery-pages" aria-label="Gallery pages" hidden>
    <button class="btn" data-direction="newer" type="button">&#8249; Newer</button>
    <button class="btn" data-direction="older" type="button">Older &#8250;</button>
  </nav>`;
}

function renderTimeline() {
  app.innerHTML = `<main class="shell">
    <header class="topbar">
      <div class="brand-lockup">
        <span class="brand-mark" aria-hidden="true"></span>
        <div><div class="brand">Little Moments</div><div class="brand-caption">A PRIVATE FAMILY ALBUM</div></div>
      </div>
      <div class="gallery-shortcuts">
        <button class="btn" id="upload-media">Upload</button>
        <button class="btn" id="gallery-menu" aria-expanded="false" aria-controls="gallery-actions">Menu</button>
      </div>
      <div class="top-actions" id="gallery-actions" hidden>
        <section class="account-profile" aria-label="Your profile">
          <span class="profile-initial" aria-hidden="true">${escapeHtml(Array.from(galleryUser?.name || galleryUser?.email || "?")[0].toUpperCase())}</span>
          <div>
            <strong dir="auto">${escapeHtml(galleryUser?.name || "Signed in as")}</strong>
            <span dir="ltr">${escapeHtml(galleryUser?.email || "")}</span>
            ${galleryUser?.name ? "" : '<a class="profile-refresh" href="/auth/google">Refresh profile</a> <small>Sign in again with Google</small>'}
          </div>
        </section>
        ${galleryUser?.isAdmin ? `<button class="btn" id="manage-access">Manage access${pendingAccessRequestCount ? ` <span class="request-badge">${pendingAccessRequestCount}</span>` : ""}</button>` : ""}
        ${galleryUser?.isAdmin ? `<button class="btn" id="website-activity">Website activity</button>` : ""}
        ${galleryUser?.isAdmin ? "" : `<button class="btn" id="request-viewer">Request access for someone</button>`}
        <button class="btn" id="refresh"><span aria-hidden="true">↻</span> Refresh</button>
        <button class="btn" type="button" data-install>Install App</button>
        ${installed ? '<button class="btn" type="button" id="saved-files">Saved offline</button>' : ""}
        <button class="btn" type="button" id="clear-thumbnails">Clear thumbnail cache</button>
        <button class="btn btn-quiet" id="logout">Sign out</button>
      </div>
    </header>
    ${galleryUser?.isAdmin ? '<aside id="upload-notices" aria-label="Recent uploads"></aside>' : ""}
    <section class="album-summary">
      <h1>Timeline</h1>
      <span>${library.total.toLocaleString()} items · ${escapeHtml(formatFileSize(library.sizeBytes))}</span>
    </section>
    <div class="timeline-tools">
      ${mediaFilterMarkup()}
      ${dateFilterMarkup()}
      <p class="subtle" id="moment-count" aria-live="polite"></p>
      ${pageControls()}
    </div>
    <div id="gallery-content"></div>
    ${pageControls()}
    <footer class="gallery-footer">
      ${galleryRefreshError ? `${escapeHtml(galleryRefreshError)} ` : ""}
      Sorted by capture date and time in India Standard Time; all media types are mixed together.
    </footer>
  </main>`;

  renderUploadNotices();
  const menu = document.querySelector("#gallery-menu");
  const actions = document.querySelector("#gallery-actions");
  function setMenuOpen(open) {
    actions.hidden = !open;
    menu.setAttribute("aria-expanded", String(open));
  }
  menu.addEventListener("click", () => setMenuOpen(actions.hidden));
  document.querySelector("#saved-files")?.addEventListener("click", () => {
    if (pendingSaves.size) showGalleryToast("Wait for offline saves to finish before opening saved files.");
    else showSaved();
  });
  document.querySelector("#clear-thumbnails").addEventListener("click", async () => {
    setMenuOpen(false);
    const result = await clearThumbnails();
    showGalleryToast(result === null ? "Thumbnail storage unavailable." : "Thumbnail cache cleared.");
  });
  menu.closest("header").addEventListener("keydown", event => {
    if (event.key === "Escape" && menu.getAttribute("aria-expanded") === "true") {
      setMenuOpen(false);
      menu.focus();
    }
  });
  const filterType = document.querySelector("#date-filter-type");
  const filterControls = {
    month: document.querySelector("#date-filter-month"),
    year: document.querySelector("#date-filter-year")
  };
  filterType.addEventListener("change", () => {
    dateFilterType = filterType.value;
    for (const [type, control] of Object.entries(filterControls)) {
      control.closest(".date-filter-control").hidden = type !== dateFilterType;
    }
    browsePage();
  });
  for (const [type, control] of Object.entries(filterControls)) {
    control.addEventListener("change", () => {
      dateFilterValues[type] = control.value;
      browsePage();
    });
  }
  document.querySelectorAll(".media-filter-option").forEach(button => {
    button.addEventListener("click", () => {
      mediaFilterType = button.dataset.mediaFilter;
      document.querySelectorAll(".media-filter-option").forEach(option => {
        option.setAttribute("aria-pressed", String(option === button));
      });
      browsePage();
    });
  });
  renderTimelineContent();
  document.querySelector("#refresh").addEventListener("click", async event => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = "Refreshing...";
    try {
      await loadGallery(true, true);
    } finally {
      button.disabled = false;
      button.innerHTML = '<span aria-hidden="true">&#8635;</span> Refresh';
    }
  });
  document.querySelector("#manage-access")?.addEventListener("click", showAdminPanel);
  document.querySelector("#website-activity")?.addEventListener("click", () => {
    setMenuOpen(false);
    showWebsiteActivity();
  });
  document.querySelector("#request-viewer")?.addEventListener("click", showViewerRequestPanel);
  document.querySelector("#upload-media")?.addEventListener("click", showUploadPanel);
  document.querySelector("#logout").addEventListener("click", async event => {
    const button = event.currentTarget;
    button.disabled = true;
    // A slow analytics request must not block sign-out.
    endWebsiteVisit();
    try {
      await api("/api/logout", { method: "POST", body: "{}" });
      cancelSaves();
      await setOfflineAccount(null).catch(() => {
        notifyAccountChange();
        showGalleryToast("Could not clear offline storage. Clear this site's data on shared devices.");
      });
      renderLogin("", false, false);
    } catch {
      button.disabled = false;
      showGalleryToast("Sign-out failed. Check your connection and try again.");
      startWebsiteVisit();
    }
  });
}
function showUploadPanel() {
  const overlay = document.createElement("div");
  overlay.className = "admin-overlay";
  overlay.innerHTML = `<section class="admin-panel feature-panel" role="dialog" aria-modal="true" aria-labelledby="upload-title">
    <header class="admin-heading">
      <div><p class="eyebrow">GOOGLE DRIVE</p><h2 id="upload-title">Upload media</h2></div>
      <button class="btn btn-quiet" id="close-upload" type="button" aria-label="Close">Close ✕</button>
    </header>
    <form class="invite-form" id="drive-upload-form">
      <label class="field" for="drive-upload-file">Photos and videos
        <input id="drive-upload-file" name="file" type="file" accept="image/*,video/*" multiple required />
      </label>
      <button class="primary" type="submit">Upload</button>
    </form>
    <div class="upload-progress" id="upload-progress" hidden>
      <progress id="upload-progress-bar" max="100" value="0"></progress>
      <span id="upload-progress-text">0%</span>
    </div>
    <p class="subtle">Select photos and videos totaling up to 1 GB per batch. You can upload more batches anytime.</p>
  </section>`;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.addEventListener("click", event => { if (event.target === overlay) close(); });
  overlay.querySelector("#close-upload").addEventListener("click", close);
  let completed = 0;
  let pendingUpload = null;
  overlay.querySelector("#drive-upload-file").addEventListener("change", () => {
    completed = 0;
    pendingUpload = null;
    overlay.querySelector("#upload-progress").hidden = true;
    overlay.querySelector("#upload-progress-bar").value = 0;
    overlay.querySelector("#upload-progress-text").textContent = "0%";
    overlay.querySelector('button[type="submit"]').textContent = "Upload";
  });
  overlay.querySelector("#drive-upload-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
    const input = form.querySelector("#drive-upload-file");
    const files = Array.from(input.files);
    let total;
    try { total = validateUploadBatch(files); }
    catch (error) { showGalleryToast(error.message); return; }
    let uploaded = files.slice(0, completed).reduce((sum, file) => sum + file.size, 0);
    input.disabled = true;
    submit.disabled = true;
    const progress = overlay.querySelector("#upload-progress");
    const progressBar = overlay.querySelector("#upload-progress-bar");
    const progressText = overlay.querySelector("#upload-progress-text");
    progress.hidden = false;
    try {
      for (; completed < files.length; completed++) {
        const file = files[completed];
        let offset = 0;
        if (pendingUpload) {
          // The last response may have been lost after Drive accepted the bytes.
          const status = await api("/api/upload/status?uploadId=" + encodeURIComponent(pendingUpload));
          if (status.status === "failed") pendingUpload = null;
          else if (status.status === "complete") offset = file.size;
          else if (status.status === "uploading" && status.uploaded_bytes < file.size) offset = status.uploaded_bytes;
          else throw new Error("Upload status could not be confirmed. Please retry.");
        }
        if (!pendingUpload) {
          const started = await api("/api/upload/start", {
            method: "POST",
            body: JSON.stringify({
              name: file.name, mimeType: file.type, sizeBytes: file.size,
              lastModified: file.lastModified
            })
          });
          pendingUpload = started.uploadId;
        }
        const chunkSize = 4 * 1024 * 1024;
        while (offset < file.size) {
          const bytes = await file.slice(offset, Math.min(offset + chunkSize, file.size)).arrayBuffer();
          const result = await api(`/api/upload/chunk?uploadId=${encodeURIComponent(pendingUpload)}&offset=${offset}`, {
            method: "PUT",
            body: bytes,
            headers: { "content-type": "application/octet-stream" }
          });
          if (!Number.isSafeInteger(result.uploadedBytes) || result.uploadedBytes <= offset ||
              result.uploadedBytes > offset + bytes.byteLength || result.complete !== (result.uploadedBytes === file.size)) {
            throw new Error("Drive did not confirm the upload.");
          }
          offset = result.uploadedBytes;
          const percent = Math.min(100, Math.floor(((uploaded + offset) / total) * 100));
          progressBar.value = percent;
          progressText.textContent = `File ${completed + 1} of ${files.length} - ${percent}%`;
        }
        pendingUpload = null;
        uploaded += file.size;
      }
      await loadGallery(true, true);
      close();
      showGalleryToast("Upload complete.");
    } catch (error) {
      input.disabled = false;
      submit.disabled = false;
      progressText.textContent = completed + " of " + files.length + " uploaded. Retry to continue.";
      submit.textContent = "Retry";
      showGalleryToast(error.message);
    }
  });
}
function watchOriginal(frame, media, item, playFallback) {
  let attempts = 0;
  const onError = () => {
    if (item.localOriginal && media.tagName === "IMG") {
      if (item.localPreview && attempts++ === 0) media.src = item.localPreview;
      else frame.classList.add("media-unavailable");
      return;
    }
    if (media.tagName === "VIDEO" && playFallback) {
      playFallback();
      return;
    }
    if (media.tagName === "IMG" && attempts < 2) {
      const preview = mediaUrl(item, true);
      attempts++;
      media.src = attempts === 1
        ? preview + (preview.includes("?") ? "&" : "?") + "preview=full"
        : preview;
      return;
    }
    frame.classList.add("media-unavailable");
  };
  const checkVideo = () => {
    if (media.tagName === "VIDEO" && !media.videoWidth) onError();
  };
  media.addEventListener("loadedmetadata", checkVideo);
  media.addEventListener("error", onError);
  if (media.error || (media.complete && !media.naturalWidth)) onError();
  return () => {
    media.removeEventListener("error", onError);
    media.removeEventListener("loadedmetadata", checkVideo);
  };
}

function viewerMedia(item) {
  const original = mediaUrl(item);
  return item.mimeType.startsWith("video/")
    ? `<video src="${original}" controls playsinline></video>`
    : `<img src="${original}" alt="${escapeHtml(item.name)}" />`;
}

function startVideo(frame, video, signal, fallback) {
  const play = document.createElement("button");
  play.type = "button";
  play.className = "tap-play";
  play.textContent = "▶ Play video";
  play.hidden = true;
  frame.appendChild(play);
  const hide = () => { play.hidden = true; };
  const start = async () => {
    hide();
    try {
      // Keep play() inside the tap that opened the viewer, before any await.
      await video.play();
    } catch (error) {
      if (signal.aborted || video.hidden || !video.paused) return;
      if (error.name === "NotSupportedError" && fallback) return fallback();
      if (!video.error) play.hidden = false;
    }
  };
  video.addEventListener("playing", hide, { signal });
  video.addEventListener("error", hide, { signal });
  play.addEventListener("click", start, { signal });
  start();
}

function showGalleryToast(message) {
  document.querySelector(".gallery-status-toast")?.remove();
  const toast = document.createElement("div");
  toast.className = "gallery-status-toast";
  toast.setAttribute("role", "status");
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 4000);
}
function showViewerRequestPanel() {
  const overlay = document.createElement("div");
  overlay.className = "admin-overlay";
  overlay.innerHTML = `
    <section class="admin-panel viewer-request-panel" role="dialog" aria-modal="true" aria-labelledby="viewer-request-title">
      <header class="admin-heading">
        <div><p class="eyebrow">FAMILY ALBUM</p><h2 id="viewer-request-title">Request authorization</h2></div>
        <button class="btn btn-quiet" id="close-viewer-request" type="button" aria-label="Close">Close ✕</button>
      </header>
      <p class="login-hint">Request gallery access for another Gmail account. An administrator must approve it.</p>
      <form class="invite-form" id="viewer-request-form">
        <label class="field" for="requested-viewer-email">Gmail address
          <input id="requested-viewer-email" name="email" type="email" placeholder="name@gmail.com" autocomplete="off" required />
        </label>
        <button class="primary" type="submit">Send request</button>
      </form>
      <div class="status" role="alert"></div>
    </section>`;
  document.body.appendChild(overlay);

  const close = () => overlay.remove();
  overlay.addEventListener("click", event => {
    if (event.target === overlay) close();
  });
  overlay.querySelector("#close-viewer-request").addEventListener("click", close);
  const form = overlay.querySelector("#viewer-request-form");
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    const status = overlay.querySelector(".status");
    submit.disabled = true;
    status.textContent = "";
    try {
      const email = new FormData(form).get("email");
      await api("/api/request-viewer", {
        method: "POST",
        body: JSON.stringify({ email })
      });
      close();
      const toast = document.createElement("div");
      toast.className = "gallery-status-toast";
      toast.setAttribute("role", "status");
      toast.textContent = "Authorization request sent to the administrators.";
      document.body.appendChild(toast);
      setTimeout(() => toast.remove(), 4000);
    } catch (error) {
      submit.disabled = false;
      status.textContent = error.message;
    }
  });
}
function createAdminOverlay() {
  const overlay = document.createElement("div");
  overlay.className = "admin-overlay";
  document.body.appendChild(overlay);
  overlay.addEventListener("click", event => {
    if (event.target === overlay) overlay.remove();
  });

  return overlay;
}

async function showWebsiteActivity() {
  const overlay = createAdminOverlay();
  overlay.innerHTML = `
    <section class="admin-panel" role="dialog" aria-modal="true" aria-labelledby="activity-title">
      <header class="admin-heading">
        <div><p class="eyebrow">FAMILY ALBUM</p><h2 id="activity-title">Website activity</h2></div>
        <button class="btn btn-quiet" type="button">Close</button>
      </header>
      <section class="access-list"><p class="request-source" id="live-status">Loading sessions...</p><ul></ul><button class="btn" id="latest" hidden>Latest sessions</button> <button class="btn" id="older" hidden>Older sessions</button></section>
    </section>`;
  overlay.querySelector("button").addEventListener("click", () => overlay.remove());
  const list = overlay.querySelector("ul");
  const status = overlay.querySelector("#live-status");
  const latest = overlay.querySelector("#latest");
  const older = overlay.querySelector("#older");
  let timer;
  let before = "";
  const stamp = value => escapeHtml(new Date(value).toLocaleString());
  latest.onclick = () => { before = ""; refresh(); };
  async function refresh() {
    clearTimeout(timer);
    if (!overlay.isConnected || !galleryUser?.isAdmin) return;
    if (!document.hidden) {
      latest.disabled = older.disabled = true;
      try {
        const { activity } = await api("/api/admin/activity" + (before ? "?before=" + before : ""));
        const rows = activity.slice(0, 100);
        status.textContent = "Session log | Updated " + new Date().toLocaleTimeString() + " | Refreshes every 5s";
        list.innerHTML = rows.map(row => `
          <li>
            <span><strong>${escapeHtml(row.email)}</strong>
              <small class="request-source">Started ${stamp(row.start_at)}</small>
              <small class="request-source">${row.end_at ? "Ended " + stamp(row.end_at) : "Last seen " + stamp(row.last_pulse_at)}</small>
            </span>
            <span>${row.online ? "<strong>&#9679; Online</strong>" : row.end_at ? "Ended" : "Inactive"}
              <small class="request-source">${formatVisitDuration(row.duration_seconds)} active</small>
            </span>
          </li>`).join("") || "<li>No sessions recorded yet</li>";
        latest.hidden = !before;
        older.hidden = activity.length <= 100;
        older.onclick = older.hidden ? null : () => { before = rows.at(-1).cursor; refresh(); };
      } catch (error) {
        list.replaceChildren();
        older.hidden = true;
        older.onclick = null;
        status.textContent = error.message;
        if (error.status === 401 || error.status === 403) return;
      } finally {
        latest.disabled = older.disabled = false;
      }
    }
    if (overlay.isConnected) timer = setTimeout(refresh, 5000);
  }
  await refresh();
}

function showAdminPanel() {
  const overlay = createAdminOverlay();
  async function render(message = "") {
    let data = { admins: [], viewers: [], accessRequests: [], accessRequestsTableAvailable: true, activeCount: 0, deletedCount: 0 };
    let loadError = "";
    try {
      const [viewers, media] = await Promise.all([
        api("/api/admin/viewers"),
        api("/api/admin/media")
      ]);
      data = { ...viewers, ...media };
    } catch (error) {
      loadError = error.message;
    }
    pendingAccessRequestCount = (data.accessRequests || []).length;
    const manageButton = document.querySelector("#manage-access");
    if (manageButton) {
      manageButton.innerHTML = `Manage access${pendingAccessRequestCount ? ` <span class="request-badge">${pendingAccessRequestCount}</span>` : ""}`;
    }
    overlay.innerHTML = `
      <section class="admin-panel" role="dialog" aria-modal="true" aria-labelledby="admin-title">
        <header class="admin-heading">
          <div><p class="eyebrow">FAMILY ALBUM</p><h2 id="admin-title">Manage access</h2></div>
          <button class="btn btn-quiet" id="close-admin" type="button" aria-label="Close">Close ✕</button>
        </header>
        <p class="login-hint">Only approved Gmail accounts can view the gallery. Changes take effect on their next request.</p>
        <div class="status" role="alert">${escapeHtml(loadError || message)}</div>
        <form class="invite-form" id="invite-viewer">
          <label class="field" for="viewer-email">Approve a Gmail address
            <input id="viewer-email" name="email" type="email" placeholder="name@gmail.com" autocomplete="off" required />
          </label>
          <button class="primary" type="submit">Add viewer</button>
        </form>
        <section class="access-list"><h3>Administrators</h3><ul>
          ${data.admins.map(email => `<li>${escapeHtml(email)} <span class="subtle">Admin</span></li>`).join("") || "<li>None configured</li>"}
        </ul></section>
        <section class="access-list access-requests-section"><h3>Access requests <span class="request-count">${data.accessRequests.length}</span></h3><ul>
          ${data.accessRequestsTableAvailable
            ? data.accessRequests.map(request => `<li class="access-request-row"><span><strong>${escapeHtml(request.email)}</strong>${request.requested_by ? `<small class="request-source">Requested by ${escapeHtml(request.requested_by)}</small>` : ""}</span><div class="access-request-actions"><button class="btn copy-request" type="button" data-email="${escapeHtml(request.email)}">Copy email</button><button class="btn approve-request" type="button" data-email="${escapeHtml(request.email)}">Approve</button><button class="btn btn-danger dismiss-request" type="button" data-email="${escapeHtml(request.email)}">Deny</button></div></li>`).join("") || "<li>No pending requests</li>"
            : "<li class=\"access-request-warning\">Access-request storage is not initialized. Apply database migration 0007, then refresh this panel.</li>"}
        </ul></section>
        <section class="access-list"><h3>Approved viewers</h3><ul>
          ${data.viewers.map(viewer => `<li><span>${escapeHtml(viewer.email)}</span><button class="btn btn-quiet remove-viewer" type="button" data-email="${escapeHtml(viewer.email)}">Remove</button></li>`).join("") || "<li>No viewers added yet</li>"}
        </ul></section>
        <section class="access-list"><h3>Media database</h3>
          <p class="subtle">${data.activeCount} active media · ${data.deletedCount} deleted metadata records</p>
          <div class="media-admin-actions">
            <button class="btn" id="refetch-media" type="button">Refetch from Drive</button>
            <button class="btn btn-quiet" id="purge-media" type="button">Delete deleted metadata</button>
          </div>
        </section>
      </section>`;

    overlay.querySelector("#close-admin").addEventListener("click", () => overlay.remove());
    const form = overlay.querySelector("#invite-viewer");
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const email = new FormData(form).get("email");
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        await api("/api/admin/viewers", { method: "POST", body: JSON.stringify({ email }) });
        await render("Viewer approved. They can now sign in with Google.");
      } catch (error) {
        await render(error.message);
      }
    });
    overlay.querySelectorAll(".remove-viewer").forEach(button => button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await api("/api/admin/viewers", { method: "DELETE", body: JSON.stringify({ email: button.dataset.email }) });
        await render("Viewer access removed.");
      } catch (error) {
        await render(error.message);
      }
    }));
    overlay.querySelectorAll(".approve-request").forEach(button => button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await api("/api/admin/access-request", { method: "POST", body: JSON.stringify({ email: button.dataset.email }) });
        await render("Access request approved.");
      } catch (error) {
        await render(error.message);
      }
    }));
    overlay.querySelectorAll(".dismiss-request").forEach(button => button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await api("/api/admin/access-request", { method: "DELETE", body: JSON.stringify({ email: button.dataset.email }) });
        await render("Access request dismissed.");
      } catch (error) {
        await render(error.message);
      }
    }));
    overlay.querySelectorAll(".copy-request").forEach(button => button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.email);
        button.textContent = "Copied";
      } catch {
        button.textContent = button.dataset.email;
      }
    }));
    overlay.querySelector("#refetch-media")?.addEventListener("click", async event => {
      event.target.disabled = true;
      try {
        await api("/api/admin/media", { method: "POST", body: JSON.stringify({ action: "refetch" }) });
        await render("Media metadata refetched from Google Drive.");
        await loadGallery(false, false);
      } catch (error) {
        await render(error.message);
      }
    });
    overlay.querySelector("#purge-media")?.addEventListener("click", async event => {
      event.target.disabled = true;
      try {
        await api("/api/admin/media", { method: "POST", body: JSON.stringify({ action: "purge-deleted" }) });
        await render("Deleted media metadata removed.");
      } catch (error) {
        await render(error.message);
      }
    });
  }
  render();
}
function pageQuery(direction, cursor) {
  const query = new URLSearchParams({ type: mediaFilterType });
  const date = dateFilterValues[dateFilterType];
  if (date) query.set("date", date);
  if (direction) query.set("direction", direction);
  if (cursor) query.set("cursor", cursor);
  return query;
}

function usePage(data, direction, cursor) {
  const previousEnd = pageStart + photos.length;
  displayedFilters = { type: mediaFilterType, date: dateFilterType, values: { ...dateFilterValues } };
  library = data.summary;
  photos = data.photos;
  page = data.page;
  if (direction === "newer") pageStart = Math.max(0, (cursor ? pageStart : library.matched) - photos.length);
  else pageStart = cursor ? previousEnd : 0;
  pageStart = Math.max(0, Math.min(pageStart, library.matched - photos.length));
}

async function browsePage(direction = "", viewer = null) {
  // Cursors belong to the displayed filters until their replacement arrives.
  if (direction && galleryRequest) return false;
  const cursor = page[direction];
  const query = pageQuery(direction, cursor);
  galleryRequest?.abort();
  const request = galleryRequest = new AbortController();
  const content = document.querySelector("#gallery-content");
  content?.setAttribute("aria-busy", "true");
  try {
    let data = await api("/api/photos?" + query, { signal: request.signal });
    // A concurrent refresh can remove the last item beyond a cursor.
    if (!data.photos.length && cursor && data.summary.matched) {
      data = await api("/api/photos?" + pageQuery(), { signal: request.signal });
      direction = "";
    }
    if (request.signal.aborted || !galleryUser || (viewer && !viewer.isConnected)) return false;
    const summaryChanged = data.summary.total !== library.total ||
      data.summary.sizeBytes !== library.sizeBytes || data.summary.months.join() !== library.months.join();
    usePage(data, direction, direction ? cursor : null);
    if (summaryChanged) renderTimeline();
    else renderTimelineContent();
    if (!viewer) document.querySelector(".timeline-tools")?.scrollIntoView({ block:"start" });
    return true;
  } catch (error) {
    if (request.signal.aborted) return false;
    if (installed && error instanceof TypeError) {
      await showSaved();
      return false;
    }
    if (error.status === 401) renderLogin("Please sign in again.");
    else {
      if (!direction && displayedFilters) {
        mediaFilterType = displayedFilters.type;
        dateFilterType = displayedFilters.date;
        Object.assign(dateFilterValues, displayedFilters.values);
        renderTimeline();
      }
      showGalleryToast("Could not load this page. Please try again.");
    }
    return false;
  } finally {
    if (galleryRequest === request) {
      galleryRequest = null;
      content?.removeAttribute("aria-busy");
    }
  }
}

async function loadGallery(silent = false, refresh = false) {
  if (!galleryUser) return;
  const user = galleryUser;
  galleryRequest?.abort();
  const request = galleryRequest = new AbortController();
  if (!silent) {
    stopThumbnails();
    app.innerHTML = '<main class="shell"><div class="loading">Loading your private gallery...</div></main>';
  }
  try {
    const query = pageQuery();
    if (refresh) query.set("refresh", "1");
    const [data, access] = await Promise.all([
      api("/api/photos?" + query, { signal: request.signal }),
      user.isAdmin ? api("/api/admin/viewers", { signal: request.signal }).catch(() => null) : null
    ]);
    if (user !== galleryUser || request.signal.aborted) return;
    uploadNotices = access?.uploadNotices || [];
    if (access) pendingAccessRequestCount = (access.accessRequests || []).length;
    usePage(data);
    lastGalleryLoadAt = Date.now();
    galleryRefreshError = data.refreshFailed ? "Drive refresh failed. Showing the saved gallery." : "";
    if (data.refreshFailed) showGalleryToast(galleryRefreshError);
    renderTimeline();
  } catch (error) {
    if (user !== galleryUser || request.signal.aborted) return;
    if (error.status === 401) {
      return renderLogin();
    }
    console.error("Could not load the gallery", error);
    if (installed && !error.status && error instanceof TypeError) return showSaved();
    if (silent && photos.length) {
      galleryRefreshError = "Refresh failed; showing the previous gallery.";
      const footer = document.querySelector(".gallery-footer");
      if (footer) footer.textContent = galleryRefreshError;
    } else {
      app.innerHTML = `<main class="shell"><div class="error">Could not load the gallery. Check your Cloudflare Worker logs and Google Drive configuration.</div><button class="btn" id="retry">Try again</button></main>`;
      document.querySelector("#retry").addEventListener("click", () => loadGallery());
    }
  } finally {
    if (galleryRequest === request) galleryRequest = null;
  }
}
function openLightbox(index, items = photos) {
  if (!items[index] || document.querySelector(".lightbox")) return;
  // One history entry per viewing session, including moves between pages.
  if (!history.state?.galleryViewer) history.pushState({ galleryViewer: true }, "");
  currentIndex = index;
  visiblePhotos = items;
  renderLightbox();
}
function renderLightbox() {
  const p = visiblePhotos[currentIndex];
  if (!p) return;
  lastViewed = p.id;
  const favorited = p.favorite;
  const media = viewerMedia(p);
  const layer = document.createElement("div");
  layer.className = "lightbox";
  layer.innerHTML = `
    <div class="lightbox-top"><span>${pageStart + currentIndex + 1} of ${library.matched}</span><div class="lightbox-actions"><button class="btn" id="rotate-media" type="button">Rotate 90°</button><a class="btn" href="${mediaUrl(p, false, true)}" download="${escapeHtml(p.name)}">Download</a></div><button class="lightbox-close" id="close-lightbox" type="button" aria-label="Close media"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button></div>
    <div class="lightbox-main"><button class="nav-btn" id="prev" aria-label="Previous">‹</button><div class="lightbox-media-frame" data-width="${Number(p.width) || 0}" data-height="${Number(p.height) || 0}">${media}</div><button class="nav-btn" id="next" aria-label="Next">›</button></div>
    <div class="lightbox-bottom">
      <span>${escapeHtml(photoDateTimeLabel(p))} · ${escapeHtml(formatFileSize(p.sizeBytes))}</span>
      <div class="lightbox-feature-actions">
        ${installed ? '<button class="btn" type="button" id="offline-media"></button>' : ""}
        <button class="btn" id="favorite-media" type="button" aria-pressed="${favorited}">${favorited ? "♥ Favorited" : "♡ Favorite"}</button>
      </div>
    </div>`;
  const frame = layer.querySelector(".lightbox-media-frame");
  const mediaElement = frame.querySelector("img,video");
  const playback = new AbortController();
  if (offlineView) layer.querySelector("#favorite-media").remove();
  const offlineButton = layer.querySelector("#offline-media");
  if (offlineButton) bindOfflineControl(offlineButton, p);
  let fallbackStarted = false;
  const playFallback = async () => {
    if (fallbackStarted || playback.signal.aborted) return;
    fallbackStarted = true;
    frame.querySelector(".tap-play")?.remove();
    releaseMedia(mediaElement);
    mediaElement.hidden = true;
    const host = document.createElement("div");
    host.className = "movie-player";
    host.textContent = "Opening video...";
    frame.appendChild(host);
    try {
      const { playMovie } = await import("./play-movie.js");
      if (playback.signal.aborted) return;
      await playMovie(host, mediaUrl(p), playback.signal, () => mediaRotations.get(p.id) || 0);
    } catch {
      if (!playback.signal.aborted) frame.classList.add("media-unavailable");
    }
  };
  const movie = !offlineView && mediaElement.tagName === "VIDEO" && (/^video\/(quicktime|mp4)/i.test(p.mimeType) || /\.mov$/i.test(p.name));
  const stopWatching = watchOriginal(frame, mediaElement, p, movie ? playFallback : null);
  document.body.appendChild(layer);
  if (mediaElement.tagName === "VIDEO" && !fallbackStarted) {
    startVideo(frame, mediaElement, playback.signal, movie ? playFallback : null);
  }
  const opener = document.activeElement;
  app.inert = true;
  layer.setAttribute("role", "dialog");
  layer.setAttribute("aria-modal", "true");
  layer.setAttribute("aria-label", p.name);
  layer.querySelector("#close-lightbox").focus({ preventScroll: true });
  const disposeViewer = () => {
    if (!layer.isConnected) return;
    window.removeEventListener("popstate", disposeViewer);
    stopWatching();
    playback.abort();
    resize?.disconnect();
    releaseMedia(mediaElement);
    layer.remove();
    document.removeEventListener("keydown", onKey);
    app.inert = false;
    opener?.focus({ preventScroll: true });
    if (returnOnline && !history.state?.galleryViewer) resumeGallery();
  };
  window.addEventListener("popstate", disposeViewer);
  const close = () => {
    if (!layer.isConnected) return;
    disposeViewer();
    if (history.state?.galleryViewer) history.back();
  };
    const rotationButton = layer.querySelector("#rotate-media");
    const applyRotation = () => {
      if (!mediaElement) return;
      const degrees = mediaRotations.get(p.id) || 0;
      const sideways = degrees % 180 !== 0;
      mediaElement.style.maxWidth = sideways ? frame.clientHeight + "px" : "";
      mediaElement.style.maxHeight = sideways ? frame.clientWidth + "px" : "";
      mediaElement.style.flexShrink = sideways ? "0" : "";
      mediaElement.style.transform = `rotate(${degrees}deg)`;
      frame.querySelector(".movie-player")?.dispatchEvent(new CustomEvent("rotate", { detail: degrees }));
    };
    const resize = window.ResizeObserver && new ResizeObserver(applyRotation);
    resize?.observe(frame);
    applyRotation();
    rotationButton?.addEventListener("click", () => {
      const degrees = ((mediaRotations.get(p.id) || 0) + 90) % 360;
      mediaRotations.set(p.id, degrees);
      applyRotation();
    });
  let moving = false;
  const move = async step => {
    if (moving) return;
    const next = currentIndex + step;
    if (next < 0 || next >= visiblePhotos.length) {
      if (page.newer || page.older) {
        moving = true;
        const loaded = await browsePage(step > 0 ? "older" : "newer", layer);
        moving = false;
        if (!loaded || !layer.isConnected) return;
        visiblePhotos = photos;
      }
      currentIndex = step > 0 ? 0 : visiblePhotos.length - 1;
    } else currentIndex = next;
    disposeViewer();
    renderLightbox();
  };
  const onKey = event => {
    if (event.key === "Escape") return close();
    if (event.target.matches("select,video,input") || event.target.closest(".movie-player")) return;
    if (event.key === "ArrowLeft") move(-1);
    if (event.key === "ArrowRight") move(1);
  };
  layer.querySelector("#close-lightbox").addEventListener("click", close);
  layer.querySelector("#prev").addEventListener("click", () => move(-1));
  layer.querySelector("#next").addEventListener("click", () => move(1));
  if (mediaElement.tagName === "IMG") {
    let start;
    frame.addEventListener("touchstart", event => {
      start = event.touches.length === 1 && (window.visualViewport?.scale ?? 1) === 1
        ? event.touches[0] : null;
    }, { passive: true });
    frame.addEventListener("touchcancel", () => { start = null; });
    frame.addEventListener("touchend", event => {
      if (!start || event.touches.length) return;
      const end = event.changedTouches[0];
      const dx = end.clientX - start.clientX;
      const dy = end.clientY - start.clientY;
      start = null;
      if (Math.abs(dx) > Math.max(60, Math.abs(dy) * 1.6)) move(dx < 0 ? 1 : -1);
    }, { passive: true });
  }
  layer.querySelector("#favorite-media")?.addEventListener("click", async event => {
    try {
      const result = await api("/api/features", { method: "POST", body: JSON.stringify({ action: "favorite", fileId: p.id }) });
      p.favorite = result.favorited;
      event.target.setAttribute("aria-pressed", String(result.favorited));
      event.target.textContent = result.favorited ? "♥ Favorited" : "♡ Favorite";
      if (mediaFilterType === "favorite" && !p.favorite) {
        if (layer.isConnected) close();
        await browsePage();
      }
    } catch (error) { showGalleryToast(error.message); }
  });
  layer.addEventListener("click", event => {
    if (event.target === layer) close();
  });
  document.addEventListener("keydown", onKey);
}
window.addEventListener("popstate", event => {
  if (event.state?.galleryViewer && lastViewed && !document.querySelector(".lightbox")) {
    const index = photos.findIndex(photo => photo.id === lastViewed);
    if (index >= 0) openLightbox(index);
  } else if (returnOnline && !document.querySelector(".lightbox")) resumeGallery();
});
onAccountChange(() => {
  if (galleryUser || offlineView) renderLogin("Your session changed in another window. Sign in again.", false, false);
});
onSavedChange(async () => {
  if (offlineView) return refreshSaved();
  const user = galleryUser;
  if (!user) return;
  const ids = await savedKeys(user.email).catch(() => null);
  if (user !== galleryUser || !ids) return;
  savedIds = new Set(ids);
  refreshOfflineControls();
});
window.addEventListener("offline", () => {
  returnOnline = false;
  if (installed && galleryUser && !offlineView) showSaved();
});
async function resumeGallery() {
  if (!offlineView || !navigator.onLine) return;
  returnOnline = false;
  const revision = offlineRevision;
  let me;
  try { me = await api("/api/me"); }
  catch { return; }
  if (revision !== offlineRevision || !navigator.onLine) return;
  if (!me.authenticated) return renderLogin("Please sign in again.");
  if (photos.some(item => item.owner !== me.email)) {
    renderLogin("Account changed.");
    return;
  }
  if (document.querySelector(".lightbox")) {
    returnOnline = true;
    showGalleryToast("Back online. Close the viewer to return to the gallery.");
    return;
  }
  location.reload();
}
window.addEventListener("online", resumeGallery);
(async function init() {
  const url = new URL(location.href);
  const error = url.searchParams.get("error");
  const email = url.searchParams.get("email") || new URLSearchParams(url.hash.slice(1)).get("email");
  if (error || email || url.searchParams.has("request")) {
    const state = url.searchParams.get("request") === "sent" && email
      ? { requestSent: true }
      : error === "not-authorized" && email ? { accessEmail: email } : null;
    history.replaceState(state, "", "/");
  }
  const initialRevision = offlineRevision;
  if (installed && !navigator.onLine) return showSaved();
  let startupError = "";
  try {
    const me = await api("/api/me");
    if (initialRevision !== offlineRevision) return;
    if (me.authenticated) {
      if (history.state?.accessEmail || history.state?.requestSent) history.replaceState(null, "", "/");
      const revision = offlineRevision;
      try {
        const ids = await setOfflineAccount(me.email);
        if (revision !== offlineRevision) return;
        savedIds = new Set(ids);
      } catch {
        if (installed) showGalleryToast("Offline storage is unavailable on this device.");
      }
      galleryUser = me;
      await loadGallery();
      await startWebsiteVisit();
      return;
    }
  } catch (error) {
    if (installed && error instanceof TypeError && !galleryUser) return showSaved();
    console.error("Could not check the current sign-in status", error);
    startupError = "Could not check sign-in status. Please try signing in again.";
  }
  const messages = {
    "auth-not-configured": "Google sign-in is not configured yet.",
    "not-authorized": "This Gmail account has not been approved by an administrator.",
    "sign-in-cancelled": "Google sign-in was cancelled.",
    "sign-in-failed": "Google sign-in could not be completed. Please try again."
  };
  const access = Boolean(history.state?.accessEmail || history.state?.requestSent);
  renderLogin(access ? startupError : messages[error] || startupError, access, !startupError);
})();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(error =>
      console.warn("Could not register the gallery service worker", error)
    );
  });
}

// Read the shared cache a minute after each scheduled Drive sync.
function latestGalleryRefresh(now) {
  const localTime = now + IST_OFFSET_MS - SYNC_GRACE_MS;
  return Math.floor(localTime / SYNC_PERIOD_MS) * SYNC_PERIOD_MS - IST_OFFSET_MS + SYNC_GRACE_MS;
}

function refreshGalleryIfDue() {
  if (galleryUser && !galleryRequest && !pageStart && !document.querySelector(".lightbox") && document.visibilityState === "visible" && lastGalleryLoadAt < latestGalleryRefresh(Date.now())) {
    loadGallery(true);
  }
}

function scheduleGalleryRefresh() {
  const now = Date.now();
  const next = latestGalleryRefresh(now) + SYNC_PERIOD_MS;
  setTimeout(() => {
    refreshGalleryIfDue();
    scheduleGalleryRefresh();
  }, next - now);
}

scheduleGalleryRefresh();
document.addEventListener("visibilitychange", () => {
  refreshGalleryIfDue();
  if (document.visibilityState === "visible") {
    if (analyticsSessionId) pulseWebsiteVisit();
    else startWebsiteVisit();
  } else {
    pulseWebsiteVisit(true);
  }
});
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", endWebsiteVisit);
  window.addEventListener("pageshow", event => {
    if (event.persisted) startWebsiteVisit();
  });
}
