import { profile, settings, setupExperience } from "./experience.js";
import { showUploadPanel, closeUpload, hasPendingUpload } from "./upload-panel.js";
import { showDuplicates } from "./duplicates.js";
import { watchThumbnails, clearThumbnails } from "./thumbnails.js";
import { setOfflineAccount, savedBlob, savedFiles, savedKeys, saveOriginal, removeSaved, onSavedChange, onAccountChange, notifyAccountChange } from "./offline.js";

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
setupExperience(() => {
  if (offlineView) showSavedPage(0);
  else if (galleryUser) browsePage();
});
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
  if (hasPendingUpload()) {
    showGalleryToast(navigator.onLine
      ? "Finish or close the upload before opening saved files."
      : "Offline. Your selection is still here. Retry when connected.");
    return;
  }
  stopRefresh();
  returnOnline = false;
  lastViewed = null;
  cancelSaves();
  ++offlineRevision;
  offlineView = true;
  galleryRequest?.abort();
  stopThumbnails();
  closeActivePreview?.();
  document.querySelector("#close-lightbox")?.click();
  closeUpload();
  document.querySelectorAll(".admin-overlay").forEach(panel => panel.remove());
  releaseSavedUrls();
  savedIndex = [];
  galleryUser = null;
  endWebsiteVisit();
  visiblePhotos = photos = [];
  pageStart = 0;
  page = { newer: null, older: null };
  app.innerHTML = `<main class="shell"><header class="topbar">
    <div class="brand-lockup"><span class="brand-mark" aria-hidden="true"></span>
      <div class="brand">Saved offline</div></div>
    <button class="btn" id="reconnect">Back to gallery</button></header>
    <details class="saved-settings"><summary>Display settings</summary>${settings()}</details>
    <p class="subtle" id="moment-count">Opening saved files…</p>
    <p class="subtle">These copies are available to anyone using this app on this device. Signing out clears them.</p>
    ${pageControls()}
    <div id="gallery-content" class="${showDetails ? "with-details" : ""}"></div>${pageControls(true)}</main>`;
  document.querySelector("#reconnect").onclick = () => {
    if (!navigator.onLine) showGalleryToast("Connect to the internet to open the full gallery.");
    else location.reload();
  };
  return refreshSaved();
}

let savedRead = 0;
let savedIndex = [];
function showSavedPage(start) {
  releaseSavedUrls();
  const size = profile.limit;
  const last = Math.max(0, Math.ceil(savedIndex.length / size) - 1) * size;
  pageStart = start < 0 ? last : start > last ? 0 : start;
  visiblePhotos = photos = savedIndex.slice(pageStart, pageStart + size);
  page = { newer: pageStart > 0, older: pageStart < last };
  renderTimelineContent();
  if (!photos.length) document.querySelector("#gallery-content").innerHTML =
    '<div class="empty">No offline files yet. When connected, open a photo or video and tap Offline to save it here.</div>';
}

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
    savedIndex = [];
    visiblePhotos = photos = [];
    document.querySelector("#gallery-content").replaceChildren();
    document.querySelector("#moment-count").textContent = "Could not open device storage.";
    return;
  }
  if (revision !== offlineRevision || read !== savedRead) return;
  const current = document.querySelector(".lightbox") && visiblePhotos[currentIndex];
  savedIndex = sortPhotosByMediaDate(rows);
  savedIds = new Set(rows.map(item => item.id));
  library = { matched: rows.length, total: rows.length, months: [] };
  let start = Math.min(pageStart, Math.max(0, rows.length - 1));
  if (current) {
    const index = savedIndex.findIndex(item => item.id === current.id &&
      item.owner === current.owner && item.modifiedTime === current.modifiedTime);
    if (index < 0) document.querySelector("#close-lightbox")?.click();
    else {
      start = index;
      currentIndex = index % profile.limit;
      document.querySelector(".lightbox-top > span").textContent = `${index + 1} of ${rows.length}`;
    }
  }
  showSavedPage(start - start % profile.limit);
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
let currentRequest = {};
let displayedFilters = null;
let lastGalleryLoadAt = 0;
let galleryRefreshError = "";
let galleryUser = null;
let pendingAccessRequestCount = 0;
let uploadNotices = [];
let noticeRequest;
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
    analyticsHeartbeat = setInterval(pulseWebsiteVisit, 30000);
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
  stopRefresh();
  returnOnline = false;
  lastViewed = null;
  cancelSaves();
  ++offlineRevision;
  offlineView = false;
  savedIndex = [];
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
  closeUpload();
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
          <svg class="album-art" viewBox="0 0 500 560" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
            <defs>
              <linearGradient id="sky" x2="0" y2="1">
                <stop stop-color="#6665a3"/><stop offset=".28" stop-color="#e9a2a4"/><stop offset=".50" stop-color="#ffd48d"/><stop offset=".68" stop-color="#e88772"/><stop offset="1" stop-color="#595785"/>
              </linearGradient>
              <linearGradient id="haze" x2="0" y2="1"><stop stop-color="#fff4be"/><stop offset="1" stop-color="#ffe492"/></linearGradient>
              <linearGradient id="shade" x2="0" y2="1"><stop stop-color="#252343" stop-opacity="0"/><stop offset="1" stop-color="#1c1b39"/></linearGradient>
              <path id="pine" d="M0 0l-6 21 3-1-8 18 5-2-9 20 12-3v9h6v-9l12 3-9-20 5 2-8-18 3 1z"/>
            </defs>
            <path fill="url(#sky)" d="M0 0h500v560H0z"/>
            <circle cx="309" cy="212" r="65" fill="#ffd6a3" opacity=".23"/>
            <circle cx="309" cy="212" r="53" fill="url(#haze)"/>
            <g fill="#ffe2bf" opacity=".5">
              <path d="M-8 139q18-7 38-5 24-27 55-4 30-2 40 8l54 4H-8Z"/>
              <path d="M361 175l60-8q19-19 40-10 20-19 50-10v29zM66 181l62-5 54 5z"/>
            </g>
            <path fill="#dd857f" d="M0 209l81-33 27 8 64 42 46 10 59-17 47 16 40-7 90-49 46-3v132H0Z"/>
            <path fill="#af667c" d="M0 214l48-12 83 38 72 16 40 21 56-18 70-15 93-45 38 7v100H0Z"/>
            <path fill="#765580" d="M0 224q105 27 188 55l68 16-43 7H0zM500 217l-71 15-65 40-87 20 51 5h172z"/>
            <path fill="#524978" d="M0 238l80 46 124 27H0zM500 260l-67 18-41 20-57 7 165 5z"/>
            <path d="M269 302h63m-47 6h37m-65 6h72m-48 8h26m-30 8h79m-100 6h46m-24 10h48m-91 10h84" stroke="#ffe6ac" stroke-width="3" stroke-linecap="round" opacity=".7"/>
            <path fill="#37375f" d="M0 304q112 8 217 68L500 503v57H0zM500 319l-62 17-159 59-129 105 350 22z"/>
            <g fill="#37375f">
              ${Array.from({length:32},(_,i) => `<use href="#pine" transform="translate(${i*6} ${318+i*1.6}) scale(${.32+((i*17)%11)/17}) translate(0 -60)"/>`).join("")}
              ${Array.from({length:25},(_,i) => `<use href="#pine" transform="translate(${500-i*6} ${321+i*2.1}) scale(${.25+((i*7)%11)/13}) translate(0 -60)"/>`).join("")}
            </g>
            <path fill="#252446" d="M0 347q113 3 196 65l99 10 205-68v206H0z"/>
            <path fill="url(#shade)" d="M0 310h500v250H0z"/>
            <path d="M157 148q9-3 15 5 3-10 14-11m12-18q6-2 11 4 4-7 10-7m-2 37q5-1 8 3 2-5 8-6" fill="none" stroke="#544363" stroke-width="2.4" stroke-linecap="round"/>
          </svg>
          <h1>Your family album</h1>
          <p class="login-intro">One private place for the photos and videos you share with family.</p>
        </div>
        <section class="login-card">
          ${showAccessRequest ? `
            <p class="eyebrow">ACCESS REQUEST</p>
            <h2>${requestSent ? "Request sent" : "Request access"}</h2>
            <p class="login-hint">${requestSent
              ? "Your request is awaiting review. Once approved, sign in again with the same Google account."
              : `Signed in as ${escapeHtml(requestedEmail)}. Request approval from the administrators.`}</p>
          ` : `
            <h2>Welcome</h2>
            <p class="login-hint">Sign in with your Gmail account to open your album or request access.</p>
            <a class="primary google-signin" href="/auth/google">
              <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#4285f4" d="M23.5 12.3q0-1.2-.22-2.3H12v4.5h6.47a5.5 5.5 0 0 1-2.4 3.5v3h3.9q3.53-3.25 3.53-8.7"/>
                <path fill="#34a853" d="M12 24q4.85 0 7.97-3l-3.9-3c-3.8 2.5-9 1-10.65-3.7H1.3v3A12 12 0 0 0 12 24"/>
                <path fill="#fbbc05" d="M5.42 14.3a7.4 7.4 0 0 1 0-4.6v-3H1.3a12 12 0 0 0 0 10.6z"/>
                <path fill="#ea4335" d="M12 4.8q2.8 0 4.65 1.8l3.48-3.4A12 12 0 0 0 1.3 6.7l4.12 3A7 7 0 0 1 12 4.8"/>
              </svg>Continue with Google
            </a>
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
          <button class="btn" type="button" data-install>${icon("offline")} Install app</button>
          ${settings(false)}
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
function monthLabel(key, style = "long") {
  if (key === "unknown") return "Date unknown";
  const [year, month] = key.split("-").map(Number);
  return formatTimelineDate(new Date(Date.UTC(year, month - 1, 15, 12)), { month:style, year:"numeric" });
}
function dateLabel(value, includeYear = true) {
  if (!value) return "Date unknown";
  return formatTimelineDate(value, { weekday:"long", month:"short", day:"numeric", year:includeYear ? "numeric" : undefined });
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
const symbols = {
  all: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  photo: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2Z M3 16l5-5 4 4 3-3 6 6 M16 8h.1",
  video: "M5 5h9q2 0 2 2v10q0 2-2 2H5q-2 0-2-2V7q0-2 2-2Z M16 10l6-4v12l-6-4",
  favorite: "M12 21 3.5 12.5C-2 6.5 6 0 12 6c6-6 14 0.5 8.5 6.5Z",
  date: "M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2Z M7 3v4m10-4v4M3 10h18M7 14h2m4 0h2m-8 3h2",
  details: "M3 4h6v6H3z M3 14h6v6H3z M13 5h8m-8 4h5m-5 6h8m-8 4h5",
  upload: "M12 16V3m-5 5 5-5 5 5M3 15v3a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-3",
  down: "m6 9 6 6 6-6",
  refresh: "M20 10a8 8 0 1 0 0 5M20 4v6h-6",
  offline: "M7 18a5 5 0 0 1-1-10 7 7 0 0 1 13 2 4 4 0 0 1-1 8 M12 11v10m-3-3 3 3 3-3",
  up: "M12 20V4m-7 7 7-7 7 7",
  check: "M4 12l5 5L20 6"
};
function icon(name) {
  return `<svg class="ui-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="${symbols[name]}"/></svg>`;
}
const collections = { all: "All", photo: "Photos", video: "Videos", favorite: "Favorites" };
let showDetails = false;
try { showDetails = localStorage.getItem("gallery-details") === "true"; } catch {}

function dateFilterMarkup() {
  const selected = dateFilterValues[dateFilterType] || "";
  const months = [...library.months];
  if (selected.length === 7 && !months.includes(selected)) months.unshift(selected);
  const years = [...new Set(months.map(month => month.slice(0,4)))];
  if (selected.length === 4 && !years.includes(selected)) years.unshift(selected);
  const option = (value, label) =>
    `<option value="${escapeHtml(value)}"${selected === value ? " selected" : ""}>${escapeHtml(label)}</option>`;
  return `<label class="date-filter">${icon("date")}
    <select id="album-date" aria-label="Filter by year or month" data-filtered="${!!selected}">
      ${option("", "All dates")}
      ${years.map(year => `<optgroup label="${escapeHtml(year)}">
        ${option(year, "All of " + year)}
        ${months.filter(month => month.startsWith(year)).map(month => option(month, monthLabel(month, "short"))).join("")}
      </optgroup>`).join("")}
    </select>${icon("down")}
  </label>`;
}
function mediaFilterMarkup() {
  return `<nav class="media-filter" aria-label="Browse album">
    ${Object.entries(collections).map(([type, label]) => `<button class="media-filter-option" type="button"
      data-media-filter="${type}" aria-pressed="${mediaFilterType === type}">${icon(type)}${label}</button>`).join("")}
  </nav>`;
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
      ${escapeHtml(label)} <span class="date-count" title="Items on this page">${count.toLocaleString()}${month ? "" : count === 1 ? " item" : " items"}</span>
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
  if (profile.name === "Lite" && pendingSaves.size && !savedIds.has(photo.id)) {
    return showGalleryToast("Wait for the current offline save to finish.");
  }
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
  const allowPreview = !offlineView && profile.name !== "Lite" && matchMedia("(hover: hover) and (pointer: fine)").matches;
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
          const seconds = Math.round(Number(p.durationMillis) / 1000);
          const duration = seconds > 0 ? Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2,"0") : "Video";
          return `<div class="photo-card${allowPreview && isVideo ? " has-hover-player" : ""}" data-photo-id="${escapeHtml(p.id)}">
            <div class="photo-visual">
              <button class="photo" data-index="${index}" aria-label="Open ${escapeHtml(p.name)}">
                <span class="thumb-wrap">
                  <img class="photo-thumbnail" data-src="${offlineView ? "" : mediaUrl(p, true)}" alt="" decoding="async" fetchpriority="${prioritize ? "high" : "auto"}" />
                  ${isVideo ? `<span class="video-label">▶ ${duration}</span>` : ""}
                </span>
              </button>
              ${allowPreview && isVideo ? `<button class="hover-preview-button" type="button" aria-label="Preview ${escapeHtml(p.name)}">▶ Preview</button>
                <span class="hover-player-popup"><button class="hover-player-close" type="button" aria-label="Close preview"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button><video class="hover-video-preview" data-src="${mediaUrl(p)}" playsinline preload="none" data-width="${p.width || 0}" data-height="${p.height || 0}"></video><a class="hover-player-download" href="${mediaUrl(p, false, true)}" download="${escapeHtml(p.name)}" aria-label="Download ${escapeHtml(p.name)}">Download</a></span>` : ""}
              ${offlineView ? "" : `<button type="button" class="card-favorite" aria-label="Favorite ${escapeHtml(p.name)}" aria-pressed="${!!p.favorite}" title="Favorite"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21 3.5 12.5C-2 6.5 6 0 12 6c6-6 14 0.5 8.5 6.5Z"/></svg></button>`}
              ${offlineView ? "" : `<a class="card-download" href="${mediaUrl(p, false, true)}" download="${escapeHtml(p.name)}" aria-label="Download ${escapeHtml(p.name)}" title="Download"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11m0 0 4-4m-4 4-4-4M5 17v3h14v-3" /></svg></a>`}
            </div>
            <button class="photo-details" data-index="${index}" aria-label="Open ${escapeHtml(p.name)}">
              <span class="photo-name">${escapeHtml(p.name)}</span>
              <span class="photo-size">${escapeHtml(formatFileSize(p.sizeBytes))}</span>
              <time class="photo-time"${mediaTimelineDate(p) ? ` datetime="${escapeHtml(mediaTimelineDate(p))}"` : ""}>${escapeHtml(photoTimeLabel(p))}</time>
            </button>
          </div>`;
        }).join("")}</div>`;
      if (day === "unknown") return grid;
      return dateGroup("day", day, dateLabel(`${day}T12:00:00+05:30`, false), dayPhotos.length, grid);
    }).join("");
    return dateGroup("month", key, monthLabel(key), monthPhotos.length, dayHtml);
  }).join("");

  const galleryContent = document.querySelector("#gallery-content");
  if (!galleryContent) return;
  galleryContent.innerHTML = filteredPhotos.length
    ? monthsHtml
    : library.total
      ? `<div class="empty">${icon(mediaFilterType)}<h2>${mediaFilterType === "favorite" && dateFilterType === "all" ? "No favorites yet" : "No matches"}</h2>
          <p>${mediaFilterType === "favorite" && dateFilterType === "all" ? "Tap the heart on a photo or video to keep it here." : "Try a different date or media type."}</p>
          <button class="btn" id="reset-filters">Show all moments</button></div>`
      : `<div class="empty">${icon("photo")}<h2>Your album is empty</h2><p>Upload a photo or video to get started.</p>
          <button class="btn" id="first-upload">Choose files</button></div>`;
  document.querySelector("#first-upload")?.addEventListener("click", () => document.querySelector("#upload-media").click());
  document.querySelector("#reset-filters")?.addEventListener("click", () => {
    mediaFilterType = dateFilterType = "all";
    document.querySelector("#album-date").value = "";
    document.querySelector("#album-date").dataset.filtered = "false";
    document.querySelectorAll(".media-filter-option").forEach(button =>
      button.setAttribute("aria-pressed", String(button.dataset.mediaFilter === "all")));
    browsePage();
  });
  if (offlineView) {
    const loadPoster = async image => {
      const item = photos[Number(image.closest(".photo").dataset.index)];
      const poster = await savedBlob(item, true).catch(() => null);
      if (!image.isConnected) return;
      if (poster) image.src = localUrl(poster);
      else image.dispatchEvent(new Event("error"));
    };
    const observer = window.IntersectionObserver && new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting || !entry.target.isConnected) continue;
        observer.unobserve(entry.target);
        loadPoster(entry.target);
      }
    }, { rootMargin: profile.margin + "px" });
    for (const image of galleryContent.querySelectorAll(".photo-thumbnail")) {
      if (observer) observer.observe(image);
      else loadPoster(image);
    }
    stopThumbnails = () => observer?.disconnect();
  } else stopThumbnails = watchThumbnails(galleryContent, galleryUser.email, profile);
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
  const title = document.querySelector("#collection-title");
  if (title) title.textContent = mediaFilterType === "all" ? "Timeline" : collections[mediaFilterType];
  const momentCount = document.querySelector("#moment-count");
  if (momentCount) {
    momentCount.textContent = library.matched > photos.length
      ? `${pageStart + 1}–${pageStart + photos.length} of ${library.matched} moments`
      : `${library.matched} ${library.matched === 1 ? "moment" : "moments"}`;
  }
  if (momentCount && !offlineView && library.sizeBytes != null && library.matched === library.total) {
    momentCount.textContent += ` · ${formatFileSize(library.sizeBytes)}`;
  }
  document.querySelectorAll(".gallery-pages").forEach(nav => {
    nav.hidden = !page.newer && !page.older;
    const size = page.size || profile.limit;
    const total = Math.max(1, Math.ceil(library.matched / size));
    const current = Math.min(total, Math.floor(pageStart / size) + 1);
    const picker = nav.querySelector(".page-picker");
    const first = Math.max(1, Math.min(current - 2, total - 4));
    const numbers = Array.from({length: Math.min(total, 5)}, (_, i) => first + i);
    function jump(n) {
      if (n === current) return;
      if (Math.abs(n - current) === 1) browsePage(n < current ? "newer" : "older");
      else browsePage("", null, false, n);
    }
    if (!picker) {
      if (first > 1) numbers.unshift(1);
      if (numbers[numbers.length - 1] < total) numbers.push(total);
    }
    const buttons = numbers.map(n => {
      const extra = n !== 1 && n !== total && Math.abs(n - current) > 1;
      return `<button type="button" class="btn${extra ? " extra-page" : ""}" data-page="${n}" aria-label="Page ${n}" ${n === current ? 'aria-current="page"' : ""}>${n}</button>`;
    }).join("");
    if (picker) {
      picker.textContent = `Page ${current} of ${total} ▾`;
      const form = nav.querySelector("form");
      form.innerHTML = `<div class="page-numbers">${buttons}</div><label>Go to page <input type="number" inputmode="numeric" min="1" max="${total}" required value="${current}"></label>
        <button class="btn" type="submit">Go</button>`;
      function toggle(open) {
        form.hidden = !open;
        picker.setAttribute("aria-expanded", String(open));
        if (!open) picker.focus({preventScroll:true});
      }
      form.hidden = true;
      picker.setAttribute("aria-expanded", "false");
      picker.onclick = () => toggle(form.hidden);
      form.onkeydown = event => { if (event.key === "Escape") toggle(false); };
      form.onsubmit = event => {
        event.preventDefault();
        toggle(false);
        jump(form.querySelector("input").valueAsNumber);
      };
    } else {
      nav.querySelector(".page-numbers").innerHTML = buttons;
    }
    for (const button of nav.querySelectorAll("[data-page]")) {
      button.onclick = () => {
        if (picker) picker.click();
        jump(Number(button.dataset.page));
      };
    }
    for (const button of nav.querySelectorAll("[data-direction]")) {
      const direction = button.dataset.direction;
      button.disabled = !page[direction];
      button.onclick = () => browsePage(direction);
    }
  });
  galleryContent.querySelectorAll(".photo-card").forEach(card => {
    const photo = filteredPhotos[photoIndexById.get(card.dataset.photoId)];
    card.querySelector(".card-favorite")?.addEventListener("click", () => toggleFavorite(photo));
    if (installed) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "card-offline";
      button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path/></svg>';
      bindOfflineControl(button, photo);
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
      noticeRequest?.abort();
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

function pageControls(bottom = false) {
  if (bottom) return `<nav class="gallery-pages bottom-pages" aria-label="Page numbers" hidden>
    <button class="btn" data-direction="newer" type="button" aria-label="Previous page"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
    <div class="page-numbers"></div>
    <button class="btn" data-direction="older" type="button" aria-label="Next page"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>
  </nav>`;
  return `<nav class="gallery-pages" aria-label="Gallery pages" hidden>
    <button class="btn" data-direction="newer" type="button">&#8249; Newer</button>
    <button class="btn page-picker" type="button" aria-expanded="false"></button>
    <button class="btn" data-direction="older" type="button">Older &#8250;</button>
    <form hidden></form>
  </nav>`;
}

function dismissAccountMenu(event) {
  const menu = document.querySelector('#gallery-menu[aria-expanded="true"]');
  if (menu && !event.target.closest("#gallery-actions, #gallery-menu")) menu.click();
}
document.addEventListener("pointerdown", dismissAccountMenu);
document.addEventListener("focusin", dismissAccountMenu);

function renderTimeline() {
  app.innerHTML = `<main class="shell">
    <header class="topbar">
      <div class="brand-lockup">
        <span class="brand-mark" aria-hidden="true"></span>
        <div class="brand">Little Moments</div>
      </div>
      <div class="gallery-shortcuts">
        ${installed ? `<button class="btn shortcut" id="open-saved" aria-label="Saved offline" title="Saved offline">${icon("offline")}</button>` : ""}
        <button class="btn" id="upload-media" aria-label="Upload" title="Upload">${icon("upload")}<span>Upload</span></button>
        <button class="btn" id="gallery-menu" aria-label="Menu" title="Account and settings" aria-expanded="false" aria-controls="gallery-actions">
          <span class="avatar">${escapeHtml(Array.from(galleryUser?.name || galleryUser?.email || "?")[0].toUpperCase())}</span>${icon("down")}
        </button>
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
        ${settings()}
        ${galleryUser?.isAdmin ? `<button class="btn" id="manage-access">Manage access${pendingAccessRequestCount ? ` <span class="request-badge">${pendingAccessRequestCount}</span>` : ""}</button>` : ""}
        ${galleryUser?.isAdmin ? `<button class="btn" id="review-duplicates">Duplicate review</button>
          <button class="btn" id="website-activity">Website activity</button>` : ""}
        ${galleryUser?.isAdmin ? "" : `<button class="btn" id="request-viewer">Request access for someone</button>`}
        <button class="btn" id="refresh">${icon("refresh")} Refresh album</button>
        <button class="btn" type="button" data-install>Install App</button>
        ${installed ? '<button class="btn" type="button" id="saved-files">Saved offline</button>' : ""}
        <button class="btn" type="button" id="clear-thumbnails">Clear thumbnail cache</button>
        <button class="btn btn-quiet" id="logout">Sign out</button>
      </div>
    </header>
    ${galleryUser?.isAdmin ? '<aside id="upload-notices" aria-label="Recent uploads"></aside>' : ""}
    <div class="timeline-tools">
      <div class="album-summary">
        <div><h1 id="collection-title">Timeline</h1>
          <p class="subtle" id="moment-count" aria-live="polite"></p>
        </div>
        <div class="view-tools">
          ${dateFilterMarkup()}
          <button class="btn" id="toggle-details" aria-label="Show file details" title="Show file details" aria-pressed="${showDetails}">${icon("details")}</button>
        </div>
      </div>
      <div class="browse-bar">
        ${mediaFilterMarkup()}
        ${pageControls()}
      </div>
      <button class="btn" id="updates-due" hidden>Gallery may have changed. Load newest</button>
    </div>
    <div class="refresh-feedback" role="status" hidden>
      <span></span><button class="btn" type="button" id="retry-refresh">Retry</button>
    </div>
    <div id="gallery-content" class="${showDetails ? "with-details" : ""}"></div>
    ${pageControls(true)}
    <footer class="gallery-footer">
      Capture dates shown in IST
      <button class="btn" id="back-top">${icon("up")} Back to top</button>
    </footer>
  </main>`;

  document.querySelector("#retry-refresh").onclick = () => refreshFromDrive();
  displayRefresh();
  document.querySelector("#back-top").onclick = () => window.scrollTo(0, 0);
  const updates = document.querySelector("#updates-due");
  updates.hidden = !pageStart || lastGalleryLoadAt >= latestGalleryRefresh(Date.now());
  updates.onclick = () => loadGallery(true);
  renderUploadNotices();
  const menu = document.querySelector("#gallery-menu");
  const actions = document.querySelector("#gallery-actions");
  function setMenuOpen(open) {
    actions.hidden = !open;
    menu.setAttribute("aria-expanded", String(open));
    if (open) menu.focus({ preventScroll:true });
  }
  menu.addEventListener("click", () => setMenuOpen(actions.hidden));
  document.querySelector("#open-saved")?.addEventListener("click", () => document.querySelector("#saved-files").click());
  actions.addEventListener("click", event => {
    if (event.target.closest("button")) {
      setMenuOpen(false);
      menu.focus();
    }
  }, true);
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
  document.querySelector("#album-date").onchange = event => {
    const value = event.target.value;
    event.target.dataset.filtered = String(!!value);
    dateFilterType = !value ? "all" : value.length === 4 ? "year" : "month";
    if (value) dateFilterValues[dateFilterType] = value;
    browsePage();
  };
  const details = document.querySelector("#toggle-details");
  details.onclick = () => {
    showDetails = !showDetails;
    details.setAttribute("aria-pressed", String(showDetails));
    document.querySelector("#gallery-content").classList.toggle("with-details", showDetails);
    try { localStorage.setItem("gallery-details", String(showDetails)); } catch {}
  };
  document.querySelectorAll(".media-filter-option").forEach(button => {
    button.addEventListener("click", () => {
      if (mediaFilterType === button.dataset.mediaFilter) {
        window.scrollTo(0, 0);
        return;
      }
      mediaFilterType = button.dataset.mediaFilter;
      document.querySelectorAll(".media-filter-option").forEach(option => {
        option.setAttribute("aria-pressed", String(option === button));
      });
      browsePage();
    });
  });
  renderTimelineContent();
  document.querySelector("#refresh").onclick = () => refreshFromDrive();
  document.querySelector("#manage-access")?.addEventListener("click", showAdminPanel);
  document.querySelector("#review-duplicates")?.addEventListener("click", () =>
    showDuplicates({api,escapeHtml,createAdminOverlay,showGalleryToast}));
  document.querySelector("#website-activity")?.addEventListener("click", () => {
    setMenuOpen(false);
    showWebsiteActivity();
  });
  document.querySelector("#request-viewer")?.addEventListener("click", showViewerRequestPanel);
  document.querySelector("#upload-media")?.addEventListener("click", () => showUploadPanel({ api, refreshFromDrive, showGalleryToast }));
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
function watchOriginal(frame, media, item, playFallback, lite = false) {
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
    if (lite && media.tagName === "IMG") {
      if (!attempts++) media.src = mediaUrl(item, true);
      else frame.classList.add("media-unavailable");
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

function viewerMedia(item, lite) {
  if (offlineView) return item.mimeType.startsWith("video/") ? "<video controls playsinline></video>"
    : `<img alt="${escapeHtml(item.name)}" />`;
  const thumbnail = mediaUrl(item, true);
  const original = lite ? thumbnail + (thumbnail.includes("?") ? "&" : "?") + "preview=lite" : mediaUrl(item);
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
        status.textContent = before ? "Earlier sessions" : "Updated " + new Date().toLocaleTimeString() + " · Refreshes every 15s";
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
        older.onclick = older.hidden ? null : () => { before = rows[rows.length - 1].cursor; refresh(); };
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
    if (overlay.isConnected && !before) timer = setTimeout(refresh, 15000);
  }
  await refresh();
}

function updateAccessCount(access) {
  pendingAccessRequestCount = (access.accessRequests || []).length;
  const button = document.querySelector("#manage-access");
  if (button) button.innerHTML = `Manage access${pendingAccessRequestCount ? ` <span class="request-badge">${pendingAccessRequestCount}</span>` : ""}`;
}

function showAdminPanel() {
  noticeRequest?.abort();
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
    if (!loadError) updateAccessCount(data);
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
          <p id="admin-refresh-status" class="subtle" role="status" hidden></p>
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
    overlay.querySelector("#refetch-media").onclick = async () => {
      const ok = await refreshFromDrive("admin");
      if (ok && overlay.isConnected) await render("Album refreshed.");
    };
    displayRefresh();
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
  const query = new URLSearchParams({ type: mediaFilterType, limit: profile.limit });
  const date = dateFilterValues[dateFilterType];
  if (date) query.set("date", date);
  if (direction) query.set("direction", direction);
  if (cursor) query.set("cursor", cursor);
  return query;
}

function usePage(data, direction, cursor) {
  currentRequest = { direction, cursor, number: data.page.offset != null ? data.page.offset / data.page.size + 1 : null };
  watchBackgroundSync(data.pendingFiles);
  const previousEnd = pageStart + photos.length;
  displayedFilters = { type: mediaFilterType, date: dateFilterType, values: { ...dateFilterValues } };
  library = data.summary;
  photos = data.photos;
  page = data.page;
  if (page.offset != null) pageStart = page.offset;
  else if (direction === "newer") pageStart = Math.max(0, (cursor ? pageStart : library.matched) - photos.length);
  else pageStart = cursor ? previousEnd : 0;
  pageStart = Math.max(0, Math.min(pageStart, library.matched - photos.length));
}

async function browsePage(direction = "", viewer = null, reload = false, number = null) {
  if (offlineView) {
    showSavedPage(number ? (number - 1) * profile.limit : pageStart + (direction === "older" ? profile.limit : -profile.limit));
    if (!viewer) window.scrollTo(0, 0);
    return true;
  }
  // Cursors belong to the displayed filters until their replacement arrives.
  if ((direction || number) && galleryRequest) return false;
  const start = pageStart;
  if (reload) {
    direction = currentRequest.direction;
    number = currentRequest.number;
  }
  if (viewer && direction === "newer" && !page.newer) {
    number = Math.ceil(library.matched / (page.size || profile.limit));
    direction = "";
  }
  let cursor = reload ? currentRequest.cursor : page[direction];
  const query = pageQuery(direction, cursor);
  if (number) query.set("page", number);
  galleryRequest?.abort();
  const request = galleryRequest = new AbortController();
  const content = document.querySelector("#gallery-content");
  content?.setAttribute("aria-busy", "true");
  try {
    let data = await api("/api/photos?" + query, { signal: request.signal });
    // A concurrent refresh can remove the last item beyond a cursor.
    if (!data.photos.length && (cursor || number) && data.summary.matched) {
      cursor = null;
      direction = "";
      const fallback = pageQuery();
      fallback.set("page", Math.ceil(data.summary.matched / profile.limit));
      data = await api("/api/photos?" + fallback, { signal: request.signal });
    }
    if (request.signal.aborted || !galleryUser || (viewer && !viewer.isConnected)) return false;
    const summaryChanged = data.summary.total !== library.total ||
      data.summary.sizeBytes !== library.sizeBytes || data.summary.months.join() !== library.months.join();
    usePage(data, direction, direction ? cursor : null);
    if (reload && cursor) pageStart = Math.max(0, Math.min(start, library.matched - photos.length));
    lastGalleryLoadAt = Date.now();
    if (summaryChanged) renderTimeline();
    else renderTimelineContent();
    const updates = document.querySelector("#updates-due");
    if (updates) updates.hidden = true;
    if (!viewer && !reload) window.scrollTo(0, 0);
    return true;
  } catch (error) {
    if (request.signal.aborted) return false;
    if (installed && error instanceof TypeError && !hasPendingUpload()) {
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

let refreshTask = null;
let refreshProgress = "";
let backgroundFiles = null;
let backgroundTimer;

function deferGalleryUpdate() {
  if (!pageStart && !galleryRequest && window.scrollY < 80 &&
      !document.querySelector(".lightbox, .admin-overlay:not([hidden]), #gallery-actions:not([hidden])")) return false;
  const updates = document.querySelector("#updates-due");
  if (updates) updates.hidden = false;
  return true;
}

// Only check on the five-minute cadence while a scan is pending. Avoid
// replacing an open viewer or moving someone off the page they are reading.
function watchBackgroundSync(count) {
  clearTimeout(backgroundTimer);
  backgroundFiles = count ?? null;
  displayRefresh();
  if (backgroundFiles == null) return;
  const user = galleryUser;
  backgroundTimer = setTimeout(async () => {
    if (user !== galleryUser || !user) return;
    if (document.hidden || refreshTask) return watchBackgroundSync(backgroundFiles);
    try {
      const status = await api("/api/refresh");
      if (user !== galleryUser || refreshTask || backgroundFiles == null) return;
      watchBackgroundSync(status.pendingFiles);
      if (status.pendingFiles == null) {
        if (!deferGalleryUpdate()) await loadGallery(true);
      }
    } catch (error) {
      if (user !== galleryUser) return;
      if (error.status === 401) return renderLogin("Please sign in again.");
      watchBackgroundSync(backgroundFiles);
    }
  }, 5 * 60 * 1000);
}

function displayRefresh() {
  const pending = backgroundFiles != null && !galleryRefreshError;
  const message = refreshProgress || galleryRefreshError ||
    (pending ? "Background refresh · " + backgroundFiles.toLocaleString() + " files checked" : "");
  const banner = document.querySelector(".refresh-feedback");
  if (banner) {
    banner.hidden = !message;
    banner.querySelector("span").textContent = message;
    banner.querySelector("button").hidden = !!refreshProgress;
    banner.querySelector("button").textContent = pending ? "Finish now" : "Retry";
  }
  const admin = document.querySelector("#admin-refresh-status");
  if (admin) {
    admin.hidden = !message;
    admin.textContent = message;
  }
  for (const button of document.querySelectorAll("#refresh, #refetch-media")) {
    button.disabled = !!refreshProgress;
  }
}

function stopRefresh() {
  noticeRequest?.abort();
  clearTimeout(backgroundTimer);
  backgroundFiles = null;
  refreshTask?.controller.abort();
  refreshTask = null;
  refreshProgress = galleryRefreshError = "";
}

function refreshFromDrive(source = "menu") {
  if (!galleryUser) return Promise.resolve(false);
  if (refreshTask) {
    // A scan started before an upload may already have passed its folder.
    if (source === "upload") return refreshTask.promise.then(() => refreshFromDrive(source));
    return refreshTask.promise;
  }
  const controller = new AbortController();
  const task = refreshTask = {controller};
  const user = galleryUser;
  const { signal } = controller;
  task.promise = (async () => {
    galleryRefreshError = "";
    refreshProgress = "Checking Google Drive…";
    displayRefresh();
    try {
      let job;
      for (let step = 0; step < 100; step++) {
        const data = await api(source === "admin" ? "/api/admin/media" : "/api/refresh", {
          method:"POST", signal,
          body:JSON.stringify({action:"refetch", job, afterUpload: !job && source === "upload"})
        });
        if (signal.aborted || galleryUser !== user) return false;
        if (data.status === "complete") {
          watchBackgroundSync(null);
          refreshProgress = "Updating the album…";
          displayRefresh();
          if (!deferGalleryUpdate() && !await loadGallery(true)) return false;
          if (!signal.aborted && source !== "upload") showGalleryToast("Album refreshed.");
          return true;
        }
        if (data.status !== "pending" || !data.job) throw new Error("Drive refresh unconfirmed. Please try again.");
        job = data.job;
        refreshProgress = `Checking Google Drive… ${data.processed.toLocaleString()} files checked`;
        displayRefresh();
      }
      throw new Error("The album is still updating. Choose Retry to continue from the last page.");
    } catch (error) {
      if (signal.aborted || user !== galleryUser) return false;
      if (error.status === 401) {
        renderLogin("Please sign in again.");
        return false;
      }
      galleryRefreshError = error instanceof TypeError
        ? "Connection interrupted. Retry to resume refreshing the album." : error.message;
      showGalleryToast(galleryRefreshError);
      return false;
    } finally {
      if (refreshTask === task) {
        refreshTask = null;
        refreshProgress = "";
        displayRefresh();
      }
    }
  })();
  return task.promise;
}

async function loadGallery(silent = false) {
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
    const data = await api("/api/photos?" + query, { signal: request.signal });
    if (user !== galleryUser || request.signal.aborted) return;
    usePage(data);
    lastGalleryLoadAt = Date.now();
    galleryRefreshError = data.refreshFailed ? "Drive refresh failed. Showing the saved gallery." : "";
    if (data.refreshFailed) showGalleryToast(galleryRefreshError);
    renderTimeline();
    // The album is usable even when the admin summary is slow or unavailable.
    if (user.isAdmin) {
      noticeRequest?.abort();
      const summary = noticeRequest = new AbortController();
      api("/api/admin/viewers", { signal: summary.signal }).then(access => {
        if (summary.signal.aborted || user !== galleryUser) return;
        updateAccessCount(access);
        uploadNotices = access.uploadNotices || [];
        renderUploadNotices();
      }, () => {});
    }
    return !data.refreshFailed;
  } catch (error) {
    if (user !== galleryUser || request.signal.aborted) return;
    if (error.status === 401) {
      return renderLogin();
    }
    console.error("Could not load the gallery", error);
    if (installed && !error.status && error instanceof TypeError && !silent) return showSaved();
    if (silent && document.querySelector("#gallery-content")) {
      galleryRefreshError = "Refresh failed; showing the previous gallery.";
      displayRefresh();
      showGalleryToast(galleryRefreshError);
    } else {
      app.innerHTML = `<main class="shell"><div class="error" role="alert">Couldn’t load the gallery. Check your connection and try again.</div><button class="btn" id="retry">Try again</button></main>`;
      document.querySelector("#retry").addEventListener("click", () => loadGallery());
    }
  } finally {
    if (galleryRequest === request) galleryRequest = null;
  }
}
const pendingFavorites = new Set();
async function toggleFavorite(p) {
  if (pendingFavorites.has(p.id)) return;
  pendingFavorites.add(p.id);
  try {
    const result = await api("/api/features", { method: "POST", body: JSON.stringify({ action: "favorite", fileId: p.id }) });
    p.favorite = result.favorited;
    const cardButton = document.querySelector(`.photo-card[data-photo-id="${CSS.escape(p.id)}"] .card-favorite`);
    cardButton?.setAttribute("aria-pressed", String(p.favorite));
    const viewerButton = document.querySelector("#favorite-media");
    if (viewerButton?.dataset.photoId === p.id) {
      viewerButton.setAttribute("aria-pressed", String(p.favorite));
      viewerButton.textContent = p.favorite ? "♥ Favorited" : "♡ Favorite";
    }
    if (mediaFilterType === "favorite" && !p.favorite) {
      if (viewerButton?.dataset.photoId === p.id) document.querySelector("#close-lightbox").click();
      if (photos.includes(p)) await browsePage("", null, true);
    }
  } catch (error) { showGalleryToast(error.message); }
  finally { pendingFavorites.delete(p.id); }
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
  const lite = !offlineView && profile.name === "Lite" && p.mimeType.startsWith("image/") &&
    (p.width * p.height > 2500000 || Number(p.sizeBytes) > 2000000 || /heic|heif/i.test(p.mimeType));
  const media = viewerMedia(p, lite);
  const layer = document.createElement("div");
  layer.className = "lightbox";
  layer.innerHTML = `
    <div class="lightbox-top"><span>${pageStart + currentIndex + 1} of ${library.matched}</span><div class="lightbox-actions"><button class="btn" id="rotate-media" type="button">Rotate 90°</button><a class="btn" ${offlineView ? "hidden" : `href="${mediaUrl(p, false, true)}"`} download="${escapeHtml(p.name)}">Download</a></div><button class="lightbox-close" id="close-lightbox" type="button" aria-label="Close media"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button></div>
    <div class="lightbox-main"><button class="nav-btn" id="prev" aria-label="Previous">‹</button><div class="lightbox-media-frame" data-width="${Number(p.width) || 0}" data-height="${Number(p.height) || 0}">${media}</div><button class="nav-btn" id="next" aria-label="Next">›</button></div>
    <div class="lightbox-bottom">
      <span>${escapeHtml(photoDateTimeLabel(p))} · ${escapeHtml(formatFileSize(p.sizeBytes))}</span>
      <div class="lightbox-feature-actions">
        ${lite ? '<button class="btn" type="button" id="load-original">Load original</button>' : ""}
        ${installed ? '<button class="btn" type="button" id="offline-media"></button>' : ""}
        <button class="btn" id="favorite-media" data-photo-id="${escapeHtml(p.id)}" type="button" aria-pressed="${favorited}">${favorited ? "♥ Favorited" : "♡ Favorite"}</button>
      </div>
    </div>`;
  const frame = layer.querySelector(".lightbox-media-frame");
  const mediaElement = frame.querySelector("img,video");
  const playback = new AbortController();
  if (installed) layer.querySelector(".lightbox-bottom").classList.add("with-offline");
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
  let stopWatching = () => {};
  let localOriginal;
  document.body.appendChild(layer);
  function startMedia(item, small = false) {
    stopWatching = watchOriginal(frame, mediaElement, item, movie ? playFallback : null, small);
    if (mediaElement.tagName === "VIDEO" && !fallbackStarted) {
      startVideo(frame, mediaElement, playback.signal, movie ? playFallback : null);
    }
  }
  if (offlineView) {
    const localPreview = app.querySelector(`.photo[data-index="${currentIndex}"] img`)?.src;
    savedBlob(p).then(blob => {
      if (playback.signal.aborted) return;
      if (!blob) throw new Error("File unavailable");
      const download = layer.querySelector("a[download]");
      download.href = mediaElement.src = localOriginal = URL.createObjectURL(blob);
      download.hidden = false;
      startMedia({ ...p, localOriginal, localPreview });
    }).catch(() => frame.classList.add("media-unavailable"));
  } else startMedia(p, lite);
  layer.querySelector("#load-original")?.addEventListener("click", event => {
    event.currentTarget.remove();
    stopWatching();
    frame.classList.remove("media-unavailable");
    mediaElement.src = mediaUrl(p);
    startMedia(p);
  });
  const opener = document.activeElement;
  document.documentElement.classList.add("viewer-open");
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
    if (!resize) window.removeEventListener("resize", applyRotation);
    releaseMedia(mediaElement);
    if (localOriginal) URL.revokeObjectURL(localOriginal);
    layer.remove();
    document.removeEventListener("keydown", onKey);
    document.documentElement.classList.remove("viewer-open");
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
    if (!resize) window.addEventListener("resize", applyRotation);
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
    frame.classList.add("photo-frame");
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
  layer.querySelector("#favorite-media")?.addEventListener("click", () => toggleFavorite(p));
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
  if (galleryUser && backgroundFiles == null && !refreshTask && !galleryRequest && !document.querySelector(".lightbox") && document.visibilityState === "visible" && lastGalleryLoadAt < latestGalleryRefresh(Date.now())) {
    if (!deferGalleryUpdate()) loadGallery(true);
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
