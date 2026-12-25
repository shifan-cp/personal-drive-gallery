import { validateUploadBatch } from "./upload-validation.js";
import {
  availableTimelineMonths,
  availableTimelineYears,
  formatFileSize,
  formatTimelineDate,
  filterPhotosByMediaType,
  filterPhotosByTimelineDate,
  mediaTimelineDate,
  sortPhotosByMediaDate,
  totalFileSize,
  timelineDayKey,
  timelineMonthKey,
  whatsappFilenameCaptureDate
} from "./timeline-dates.js";

const app = document.querySelector("#app");
const DATE_CACHE_KEY = "little-moments.capture-dates.v1";
const HOVER_VOLUME_KEY = "little-moments.hover-volume.v1";
const SYNC_PERIOD_MS = 2 * 60 * 60 * 1000;
const IST_OFFSET_MS = 330 * 60 * 1000;
const SYNC_GRACE_MS = 60 * 1000;
let photos = [];
let visiblePhotos = [];
let dateFilterType = "all";
const dateFilterValues = { month: "", year: "" };
let mediaFilterType = "all";
let currentIndex = 0;
let dateScanFailureCount = 0;
let embeddedDateFallbackCount = 0;
let filenameDateFallbackCount = 0;
let galleryLoadInProgress = false;
let lastGalleryLoadAt = 0;
let galleryRefreshError = "";
let galleryUser = null;
let pendingAccessRequestCount = 0;
let uploadNotices = [];
let featureData = { favorites: [], notificationPreferences: {} };
const mediaRotations = new Map();
let hoverPreviewVolume = readHoverPreviewVolume();

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}
function readHoverPreviewVolume() {
  try {
    const saved = localStorage.getItem(HOVER_VOLUME_KEY);
    if (saved === null) return 0.5;
    const volume = Number(saved);
    return Number.isFinite(volume) && volume >= 0 && volume <= 1 ? volume : 0.5;
  } catch (error) {
    console.warn("Could not read the hover-preview volume setting", error);
    return 0.5;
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
function renderLogin(message = "", showAccessRequest = false) {
  closeActivePreview?.();
  featureData = { favorites: [], notificationPreferences: {} };
  const url = new URL(location.href);
  const requestedEmail = url.searchParams.get("email") || "";
  const requestSent = url.searchParams.get("request") === "sent";
  app.innerHTML = `
    <main class="login-wrap">
      <section class="login-panel">
        <div class="login-story">
          <div class="brand-lockup">
            <span class="brand-mark" aria-hidden="true"></span>
            <span class="brand-caption">A PRIVATE FAMILY ALBUM</span>
          </div>
          <p class="eyebrow">THE LITTLE THINGS, KEPT CLOSE</p>
          <h1>Every day has<br />a little magic.</h1>
          <p class="login-intro">A quiet place for the smiles, milestones, and moments you’ll want to remember.</p>
        </div>
        <section class="login-card">
          ${showAccessRequest ? `
            <p class="eyebrow">ACCESS REQUEST</p>
            <h2>${requestSent ? "Request sent" : "Request access"}</h2>
            <p class="login-hint">${requestSent
              ? `We notified the administrators for ${escapeHtml(requestedEmail)}.`
              : `Signed in as ${escapeHtml(requestedEmail)}. Request approval from the administrators.`}</p>
          ` : `
            <p class="eyebrow">WELCOME BACK</p>
            <h2>Come on in</h2>
            <p class="login-hint">Sign in with an approved Gmail account to view this private family album.</p>
            <a class="primary google-signin" href="/auth/google">Continue with Google <span aria-hidden="true">→</span></a>
          `}
          ${showAccessRequest && !requestSent ? `
            <form class="access-request-form" id="access-request-form">
              <input type="hidden" name="email" value="${escapeHtml(requestedEmail)}" />
              <button class="secondary" type="submit">Request authorization</button>
            </form>
          ` : ""}
          <div class="status" role="alert">${escapeHtml(message)}</div>
        </section>
      </section>
    </main>`;
  app.querySelector("#access-request-form")?.addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
    const email = new FormData(form).get("email");
    submit.disabled = true;
    try {
      await api("/api/access-request", { method: "POST", body: JSON.stringify({ email }) });
      form.remove();
      const url = new URL(location.href);
      url.searchParams.set("request", "sent");
      history.replaceState(null, "", `${url.pathname}${url.search}`);
      renderLogin("Your access request was sent to the administrators.", true);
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
  return dateTimeLabel(date);
}
function dayKey(photo) {
  return timelineDayKey(mediaTimelineDate(photo));
}
function mediaUrl(photo, thumbnail = false) {
  return `/api/${thumbnail ? "thumbnail" : "media"}/${encodeURIComponent(photo.id)}`;
}
function dateFilterMarkup() {
  const months = availableTimelineMonths(photos);
  const years = availableTimelineYears(photos);
  if (!months.includes(dateFilterValues.month)) dateFilterValues.month = "";
  if (!years.includes(dateFilterValues.year)) dateFilterValues.year = "";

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
  if (!image.matches?.(".photo-thumbnail, .memory-story-ring img")) return;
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

function renderTimelineContent() {
  closeActivePreview?.();
  const dateFilteredPhotos = filterPhotosByTimelineDate(
    photos,
    dateFilterType,
    dateFilterValues[dateFilterType] || ""
  );
  const favoriteIds = new Set(featureData.favorites.map(item => item.file_id));
  const favoriteFilteredPhotos = mediaFilterType === "favorite"
    ? dateFilteredPhotos.filter(photo => favoriteIds.has(photo.id))
    : dateFilteredPhotos;
  const mediaFilteredPhotos = mediaFilterType === "favorite"
    ? favoriteFilteredPhotos
    : filterPhotosByMediaType(favoriteFilteredPhotos, mediaFilterType);
  const filteredPhotos = mediaFilteredPhotos;
  const photoIndexById = new Map(filteredPhotos.map((photo, index) => [photo.id, index]));
  const groups = groupByMonth(filteredPhotos);
  const monthsHtml = groups.map(([key, monthPhotos]) => {
    const days = new Map();
    for (const p of monthPhotos) {
      const day = dayKey(p);
      if (!days.has(day)) days.set(day, []);
      days.get(day).push(p);
    }
    const dayHtml = [...days.entries()].sort((a,b) => b[0].localeCompare(a[0])).map(([day, dayPhotos]) => `
      <section class="day-group">
        <h3 class="day-title">${escapeHtml(day === "unknown" ? "Date unknown" : dateLabel(`${day}T12:00:00+05:30`))}</h3>
        <div class="grid">${dayPhotos.map(p => {
          const index = photoIndexById.get(p.id);
          const isVideo = p.mimeType.startsWith("video/");
          return `<div class="photo-card${isVideo ? " has-hover-player" : ""}" data-photo-id="${escapeHtml(p.id)}">
            <div class="photo-visual">
              <button class="photo" data-index="${index}" aria-label="Open ${escapeHtml(p.name)}">
                <span class="thumb-wrap">
                  <img class="photo-thumbnail" src="${mediaUrl(p, true)}" alt="" loading="lazy" decoding="async" fetchpriority="low" />
                </span>
              </button>
              ${isVideo ? `<button class="hover-preview-button" type="button" aria-label="Preview ${escapeHtml(p.name)}">▶ Preview</button>` : ""}
              ${isVideo ? `<span class="hover-player-popup"><button class="hover-player-close" type="button" aria-label="Close preview"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button><video class="hover-video-preview" data-src="${mediaUrl(p)}" playsinline preload="none" data-width="${p.width || 0}" data-height="${p.height || 0}"></video><a class="hover-player-download" href="${mediaUrl(p)}?download=1" download="${escapeHtml(p.name)}" aria-label="Download ${escapeHtml(p.name)}">Download</a></span>` : ""}
              <a class="card-download" href="${mediaUrl(p)}?download=1" download="${escapeHtml(p.name)}" aria-label="Download ${escapeHtml(p.name)}" title="Download"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11m0 0 4-4m-4 4-4-4M5 17v3h14v-3" /></svg></a>
            </div>
            <button class="photo-details" data-index="${index}" aria-label="Open ${escapeHtml(p.name)}">
              <span class="photo-name">${escapeHtml(p.name)}</span>
              <span class="photo-size">${escapeHtml(formatFileSize(p.sizeBytes))}</span>
              <time class="photo-time"${mediaTimelineDate(p) ? ` datetime="${escapeHtml(mediaTimelineDate(p))}"` : ""}>${escapeHtml(photoTimeLabel(p))}</time>
            </button>
          </div>`;
        }).join("")}</div>
      </section>`).join("");
    return `<section class="month"><h2>${escapeHtml(monthLabel(key))}</h2>${dayHtml}</section>`;
  }).join("");

  const galleryContent = document.querySelector("#gallery-content");
  if (!galleryContent) return;
  galleryContent.innerHTML = filteredPhotos.length
    ? monthsHtml
    : photos.length
      ? '<div class="empty">No photos or videos match these filters.</div>'
      : '<div class="empty">No images or videos were found in the connected Drive folder.</div>';
  const momentCount = document.querySelector("#moment-count");
  if (momentCount) {
    momentCount.textContent = `${filteredPhotos.length} ${filteredPhotos.length === 1 ? "moment" : "moments"}`;
  }
  galleryContent.querySelectorAll(".photo-card").forEach(card => {
    const preview = card.querySelector(".hover-video-preview");
    if (!preview) return;
    const popup = card.querySelector(".hover-player-popup");
    const previewButton = card.querySelector(".hover-preview-button");
    const closeButton = card.querySelector(".hover-player-close");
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
      if (thumbnail) preview.poster = thumbnail.src;
      preview.src = preview.dataset.src;
      card.classList.add("hover-player-active");
      if (previewButton) previewButton.style.display = "none";
      sizeHoverPlayer();
      preview.volume = hoverPreviewVolume;
      preview.muted = hoverPreviewVolume === 0;
      preview.controls = true;
      preview.play().catch(error => {
        if (error.name === "NotAllowedError") {
          const status = document.querySelector("#preview-audio-status");
          if (status) status.textContent = "Your browser blocked hover audio. Adjust the volume control, then preview again.";
        } else if (error.name !== "AbortError") {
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
function memoryStoryImage(photo) {
  return photo
    ? `<img src="${mediaUrl(photo, true)}" loading="lazy" decoding="async" alt="" />`
    : `<span class="memory-story-avatar">Moments</span>`;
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
        ${galleryUser?.isAdmin ? "" : `<button class="btn" id="request-viewer">Request access for someone</button>`}
        ${featureData.notificationPreferences?.new_media == null
          ? '<span role="status">Email preference unavailable. Refresh to retry.</span>'
          : `<label class="btn"><input type="checkbox" id="media-alerts" ${Number(featureData.notificationPreferences.new_media) ? "checked" : ""} /> Email me about new photos and videos</label>`}
        <button class="btn" id="refresh"><span aria-hidden="true">↻</span> Refresh</button>
        <button class="btn" type="button" id="about-gallery" aria-haspopup="dialog">About Little Moments</button>
        <button class="btn btn-quiet" id="logout">Sign out</button>
      </div>
    </header>
    ${galleryUser?.isAdmin ? '<aside id="upload-notices" aria-label="Recent uploads"></aside>' : ""}
    <section class="welcome">
      <div class="welcome-copy">
        <p class="eyebrow">THE DAYS YOU’LL WANT TO KEEP</p>
        <h1>Moments to treasure,<br />all in one place.</h1>
        <p>Little smiles, big milestones, and everything in between.</p>
      </div>
      <div class="collection-stat">
        <span class="stat-number">${photos.length}</span>
        <span class="stat-label">photos &amp; videos<br />to look back on</span>
        <span class="stat-total">Total size: ${escapeHtml(formatFileSize(totalFileSize(photos)))}</span>
        <span class="stat-sparkle" aria-hidden="true">✳</span>
      </div>
    </section>
    <section class="memory-stories" aria-label="Memories">
      <button class="memory-story" type="button" data-memory="today">
        <span class="memory-story-ring"><span class="memory-story-avatar">Today</span></span>
        <span class="memory-story-label">On this day</span>
      </button>
      ${Array.from({ length: 12 }, (_, index) => {
        const months = index + 1;
        const matches = filterMemoryMatches(months, null);
        return matches.length ? `
          <button class="memory-story" type="button" data-memory="month" data-months="${months}">
            <span class="memory-story-ring">${memoryStoryImage(matches[0])}</span>
            <span class="memory-story-label">${months} month${months === 1 ? "" : "s"} ago</span>
          </button>` : "";
      }).join("")}
      ${Array.from({ length: 10 }, (_, index) => {
        const years = index + 1;
        const matches = filterMemoryMatches(null, years);
        return matches.length ? `
          <button class="memory-story" type="button" data-memory="year" data-years="${years}">
            <span class="memory-story-ring">${memoryStoryImage(matches[0])}</span>
            <span class="memory-story-label">${years} year${years === 1 ? "" : "s"} ago</span>
          </button>` : "";
      }).join("")}
    </section>
    <div class="timeline-heading">
      <div><p class="eyebrow">YOUR FAMILY STORY</p><h2>Memory lane</h2></div>
    </div>
    <div class="timeline-tools">
      ${mediaFilterMarkup()}
      ${dateFilterMarkup()}
      <label class="preview-audio-control" for="preview-volume">
        <span>Preview volume</span>
        <input id="preview-volume" type="range" min="0" max="100" step="5" value="${Math.round(hoverPreviewVolume * 100)}" />
        <output id="preview-volume-value">${Math.round(hoverPreviewVolume * 100)}%</output>
      </label>
      <span class="preview-audio-status" id="preview-audio-status" role="status" aria-live="polite"></span>
      <p class="subtle" id="moment-count"></p>
    </div>
    <div id="gallery-content"></div>
    <footer class="gallery-footer">
      ${dateScanFailureCount ? `${dateScanFailureCount} items could not be checked for embedded dates. ` : ""}
      ${filenameDateFallbackCount ? `${filenameDateFallbackCount} items use dates from their WhatsApp filenames. ` : ""}
      ${embeddedDateFallbackCount ? `${embeddedDateFallbackCount} items have no readable capture date, so their Drive dates are shown. ` : ""}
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
    renderTimelineContent();
  });
  for (const [type, control] of Object.entries(filterControls)) {
    control.addEventListener("change", () => {
      dateFilterValues[type] = control.value;
      renderTimelineContent();
    });
  }
  document.querySelectorAll(".media-filter-option").forEach(button => {
    button.addEventListener("click", () => {
      mediaFilterType = button.dataset.mediaFilter;
      document.querySelectorAll(".media-filter-option").forEach(option => {
        option.setAttribute("aria-pressed", String(option === button));
      });
      renderTimelineContent();
    });
  });
  document.querySelector("#preview-volume").addEventListener("input", event => {
    hoverPreviewVolume = Number(event.target.value) / 100;
    document.querySelector("#preview-volume-value").value = `${event.target.value}%`;
    document.querySelector("#preview-audio-status").textContent = "";
    try {
      localStorage.setItem(HOVER_VOLUME_KEY, String(hoverPreviewVolume));
    } catch (error) {
      console.warn("Could not save the hover-preview volume setting", error);
    }
    document.querySelectorAll(".hover-video-preview").forEach(preview => {
      preview.volume = hoverPreviewVolume;
      preview.muted = hoverPreviewVolume === 0;
    });
  });
  renderTimelineContent();
  document.querySelector("#refresh").addEventListener("click", () => loadGallery(false, true));
  document.querySelector("#manage-access")?.addEventListener("click", showAdminPanel);
  document.querySelector("#request-viewer")?.addEventListener("click", showViewerRequestPanel);
  document.querySelector("#upload-media")?.addEventListener("click", showUploadPanel);
  document.querySelector("#about-gallery").addEventListener("click", showAboutGallery);
  document.querySelector("#media-alerts")?.addEventListener("change", saveMediaAlerts);
  document.querySelectorAll(".memory-story").forEach(button => button.addEventListener("click", () => {
    const { months, years } = button.dataset;
    const matches = filterMemoryMatches(
      months ? Number(months) : null,
      years ? Number(years) : null
    );
    if (matches.length) startMemorySlideshow(matches);
    else showGalleryToast("No memories for this period.");
  }));
  document.querySelector("#logout").addEventListener("click", async () => {
    try { await api("/api/logout", { method:"POST", body:"{}" }); }
    finally {
      galleryUser = null;
      renderLogin();
    }
  });
}
async function refreshFeatureData() {
  try { featureData = await api("/api/features"); }
  catch (error) { console.error("Could not load gallery features", error); }
}
function filterMemoryMatches(monthsAgo, yearsAgo) {
  const target = new Date();
  const onThisDay = monthsAgo === null && yearsAgo === null;
  if (!onThisDay) {
    target.setDate(1);
    target.setMonth(target.getMonth() - (monthsAgo ?? yearsAgo * 12));
  }
  return photos.filter(photo => {
    const value = mediaTimelineDate(photo);
    if (!value) return false;
    const date = new Date(value);
    return date.getMonth() === target.getMonth() && (onThisDay
      ? date.getDate() === target.getDate()
      : date.getFullYear() === target.getFullYear());
  });
}
function showAboutGallery() {
  const dialog = document.createElement("dialog");
  dialog.className = "about-gallery";
  dialog.setAttribute("aria-labelledby", "about-title");
  dialog.innerHTML = `
    <header>
      <p class="eyebrow">FAMILY ALBUM</p>
      <form method="dialog"><button class="btn" autofocus>Close</button></form>
    </header>
    <h2 id="about-title">About Little Moments</h2>
    <p>Little Moments is a private family memory gallery. Approved members can browse, download and upload photos and videos.</p>
    <dl>
      <dt>Your profile and family access</dt>
      <dd>Open <strong>Menu</strong> to see the Google account currently signed in. Choose <strong>Refresh profile</strong> to update your display name if needed.</dd>
      <dd>${galleryUser?.isAdmin
        ? "Choose <strong>Manage access</strong> to review authorization requests, approve or remove viewers, and manage the media database."
        : "Choose <strong>Request access for someone</strong>, enter their Gmail address, and wait for an administrator to approve or reject it."}</dd>
      <dt>Browse and preview</dt>
      <dd>Use <strong>Memory lane</strong> to browse by media type, month or year. Open an item for a full-size view, rotate control or download.</dd>
      <dt>Memories and slideshows</dt>
      <dd>Use the story-style cards to open <strong>On this day</strong>, 1–12 months ago or 1–10 years ago. Matching photos and videos can play as an automatic slideshow.</dd>
      <dt>Private favorites</dt>
      <dd>Choose <strong>Favorite</strong> to save an item to your private <strong>Favorites</strong> list. Choose <strong>Favorited</strong> to remove it. Favorites are account-specific.</dd>
      <dt>Upload in original quality</dt>
      <dd>Choose <strong>Upload</strong> to add photos or videos directly to the configured Drive folder. Photos may be up to 10 MB and videos up to 500 MB each. Interrupted uploads can be retried.</dd>
      <dd>Uploaded files retain embedded metadata, including dates and any location details. Downloaded copies may expose embedded metadata, so remove location data first if that is not desired.</dd>
      <dt>When new items appear</dt>
      <dd>The gallery checks for media updates every two hours. Choose <strong>Refresh</strong> to check sooner.</dd>
      <dt>Email updates</dt>
      <dd>New account welcome emails and access-request notifications are sent automatically. New-media alerts are enabled for new accounts and can be changed in <strong>Menu</strong>.</dd>
      <dt>Upload notices</dt>
      <dd>Administrators see grouped upload notices for newly added photos and videos. Dismiss a notice after reviewing the upload. Upload notices are separate from personal email alerts.</dd>
    </dl>`;
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.appendChild(dialog);
  dialog.showModal();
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
  overlay.querySelector("#drive-upload-file").addEventListener("change", () => {
    completed = 0;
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
        const started = await api("/api/upload/start", {
          method: "POST",
          body: JSON.stringify({
            name: file.name, mimeType: file.type, sizeBytes: file.size,
            lastModified: file.lastModified
          })
        });
        const chunkSize = 4 * 1024 * 1024;
        let offset = 0;
        while (offset < file.size) {
          const bytes = await file.slice(offset, Math.min(offset + chunkSize, file.size)).arrayBuffer();
          const result = await api(`/api/upload/chunk?uploadId=${encodeURIComponent(started.uploadId)}&offset=${offset}`, {
            method: "PUT",
            body: bytes,
            headers: { "content-type": "application/octet-stream" }
          });
          offset += bytes.byteLength;
          const percent = Math.min(100, Math.floor(((uploaded + offset) / total) * 100));
          progressBar.value = percent;
          progressText.textContent = `File ${completed + 1} of ${files.length} - ${percent}%`;
          if (result.complete !== (offset === file.size)) throw new Error("Drive did not confirm the upload.");
        }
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
function viewerMedia(item, slideshow) {
  const original = mediaUrl(item);
  const thumb = mediaUrl(item, true);
  if (item.mimeType.startsWith("video/")) {
    return `<video src="${original}" poster="${thumb}" autoplay playsinline ${slideshow ? "muted loop" : "controls"}></video>`;
  }
  return `<img src="${original}" fetchpriority="high" decoding="async" alt="${escapeHtml(item.name)}" />
    <img class="viewer-placeholder" src="${thumb}" alt="" aria-hidden="true" />`;
}

function watchViewerMedia(container, onReady) {
  const media = container.querySelector("img,video");
  const placeholder = container.querySelector(".viewer-placeholder");
  const video = media.tagName === "VIDEO";
  const events = new AbortController();
  const options = { signal: events.signal, once: true };
  const finish = () => {
    events.abort();
    placeholder?.remove();
    onReady?.();
  };
  placeholder?.addEventListener("error", () => placeholder.remove(), options);
  media.addEventListener("error", () => {
    container.classList.add("media-unavailable");
    finish();
  }, options);
  media.addEventListener(video ? "playing" : "load", finish, options);
  if (video ? !media.paused && media.readyState >= 3 : media.complete && media.naturalWidth) finish();
  return () => {
    events.abort();
    releaseMedia(media);
    placeholder?.remove();
  };
}

function startMemorySlideshow(items) {
  if (!items.length) return;
  closeActivePreview?.();
  let index = 0;
  const layer = document.createElement("div");
  layer.className = "memory-slideshow";
  document.body.appendChild(layer);
  let timer = null;
  let release;
  const renderSlide = () => {
    clearTimeout(timer);
    release?.();
    const item = items[index];
    layer.innerHTML = `
      <button class="memory-slideshow-close" type="button" aria-label="Close slideshow">Close ✕</button>
      <button class="memory-slideshow-nav prev" type="button" aria-label="Previous">‹</button>
      <div class="memory-slideshow-media">
        ${viewerMedia(item, true)}
      </div>
      <button class="memory-slideshow-nav next" type="button" aria-label="Next">›</button>
      <div class="memory-slideshow-caption">${index + 1} / ${items.length} · ${escapeHtml(item.name)}</div>`;
    release = watchViewerMedia(layer.querySelector(".memory-slideshow-media"), () => {
      if (items.length > 1) {
        timer = setTimeout(() => {
          index = (index + 1) % items.length;
          renderSlide();
        }, 5000);
      }
    });
    layer.querySelector(".memory-slideshow-close").addEventListener("click", close);
    layer.querySelector(".prev").addEventListener("click", () => {
      index = (index - 1 + items.length) % items.length;
      renderSlide();
    });
    layer.querySelector(".next").addEventListener("click", () => {
      index = (index + 1) % items.length;
      renderSlide();
    });
  };
  const close = () => {
    clearTimeout(timer);
    release?.();
    layer.remove();
  };
  renderSlide();
}
async function saveMediaAlerts(event) {
  const input = event.currentTarget;
  const newMedia = input.checked;
  input.disabled = true;
  try {
    await api("/api/features", { method: "POST", body: JSON.stringify({
      action: "notification-preferences", newMedia
    }) });
    featureData.notificationPreferences.new_media = Number(newMedia);
    showGalleryToast(newMedia ? "New media emails enabled." : "New media emails turned off.");
  } catch (error) {
    input.checked = !newMedia;
    showGalleryToast(error.message);
  } finally {
    input.disabled = false;
  }
}
function showGalleryToast(message) {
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
function showAdminPanel() {
  const overlay = document.createElement("div");
  overlay.className = "admin-overlay";
  document.body.appendChild(overlay);
  overlay.addEventListener("click", event => {
    if (event.target === overlay) overlay.remove();
  });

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
function readCaptureDateCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(DATE_CACHE_KEY) || "{}");
    return cached && typeof cached === "object" && !Array.isArray(cached) ? cached : {};
  } catch (error) {
    console.warn("Could not read the local capture-date cache", error);
    return {};
  }
}
function writeCaptureDateCache(cache) {
  try {
    localStorage.setItem(DATE_CACHE_KEY, JSON.stringify(cache));
  } catch (error) {
    console.warn("Could not save the local capture-date cache", error);
  }
}
function captureDateCacheKey(photo) {
  return `${photo.id}:${photo.modifiedTime || ""}`;
}
async function resolveEmbeddedDates(items, batches, showProgress = true) {
  const cache = readCaptureDateCache();
  const photoById = new Map(items.map(photo => [photo.id, photo]));
  const currentKeys = new Set();
  const pendingIds = new Set();
  for (const photo of items) {
    if (!photo.needsEmbeddedDate) continue;
    const key = captureDateCacheKey(photo);
    currentKeys.add(key);
    if (Object.prototype.hasOwnProperty.call(cache, key)) {
      const filenameDate = whatsappFilenameCaptureDate(photo.name);
      photo.capturedAt = cache[key] || filenameDate || photo.driveCreatedAt || null;
      photo.captureDateSource = cache[key] ? "embedded" : filenameDate ? "filename" : "drive-created";
    } else {
      pendingIds.add(photo.id);
    }
  }
  for (const key of Object.keys(cache)) {
    if (!currentKeys.has(key)) delete cache[key];
  }

  const queue = (batches || []).map(batch => ({
    token: batch.token,
    ids: batch.ids.filter(id => pendingIds.has(id))
  })).filter(batch => batch.ids.length);
  let scanned = 0;
  let failed = 0;
  if (queue.length) {
    const total = queue.reduce((count, batch) => count + batch.ids.length, 0);
    const renderProgress = () => {
      app.innerHTML = `<main class="shell"><div class="loading" aria-live="polite">Checking original capture dates: ${scanned} of ${total}…</div></main>`;
    };
    if (showProgress) renderProgress();
    async function scanQueue() {
      // Let the browser start visible thumbnails before background metadata requests.
      await new Promise(resolve => setTimeout(resolve, 500));
      while (queue.length) {
        while (closeActivePreview || document.querySelector(".lightbox, .memory-slideshow")) {
          await new Promise(resolve => setTimeout(resolve, 500));
        }
        const batch = queue.shift();
        try {
          const result = await api("/api/media-dates", {
            method: "POST",
            body: JSON.stringify({ token: batch.token, ids: batch.ids })
          });
          for (const item of result.dates || []) {
            const photo = photoById.get(item.id);
            if (!photo) continue;
            const filenameDate = whatsappFilenameCaptureDate(photo.name);
            photo.capturedAt = item.capturedAt || filenameDate || photo.driveCreatedAt || null;
            photo.captureDateSource = item.capturedAt ? "embedded" : filenameDate ? "filename" : "drive-created";
            cache[captureDateCacheKey(photo)] = item.capturedAt || null;
          }
        } catch (error) {
          console.error("Could not read original media dates", error);
          failed += batch.ids.length;
          for (const id of batch.ids) {
            const photo = photoById.get(id);
            if (!photo) continue;
            const filenameDate = whatsappFilenameCaptureDate(photo.name);
            photo.capturedAt = filenameDate || photo.driveCreatedAt || null;
            photo.captureDateSource = filenameDate ? "filename" : "drive-created";
          }
        }
        scanned += batch.ids.length;
        if (showProgress) renderProgress();
      }
    }
    await scanQueue();
  }
  writeCaptureDateCache(cache);
  dateScanFailureCount = failed;
  filenameDateFallbackCount = items.filter(photo =>
    photo.needsEmbeddedDate && photo.captureDateSource === "filename"
  ).length;
  embeddedDateFallbackCount = items.filter(photo =>
    photo.needsEmbeddedDate && photo.captureDateSource === "drive-created"
  ).length;
  return scanned;
}
async function loadGallery(silent = false, refresh = false) {
  if (galleryLoadInProgress) return;
  galleryLoadInProgress = true;
  if (!silent) app.innerHTML = `<main class="shell"><div class="loading">Loading your private gallery…</div></main>`;
  try {
    const [data, access, features] = await Promise.all([
      api(refresh ? `/api/photos?refresh=1&_=${Date.now()}` : `/api/photos?_=${Date.now()}`),
      galleryUser?.isAdmin ? api("/api/admin/viewers").catch(() => null) : Promise.resolve(null),
      api("/api/features").catch(() => null)
    ]);
    if (features) featureData = features;
    uploadNotices = access?.uploadNotices || [];
    if (access) {
      pendingAccessRequestCount = (access.accessRequests || []).length;
    }
    const nextPhotos = data.photos || [];
    // Cached dates are applied synchronously before the first render.
    const scan = resolveEmbeddedDates(nextPhotos, data.dateBatches || [], false);
    photos = sortPhotosByMediaDate(nextPhotos);
    lastGalleryLoadAt = Date.now();
    galleryRefreshError = "";
    renderTimeline();
    const initialOrder = photos;
    scan.then(scanned => {
      if (!scanned || photos !== initialOrder || !galleryUser) return;
      photos = sortPhotosByMediaDate(nextPhotos);
      if (!closeActivePreview) renderTimelineContent();
    }).catch(error => console.error("Could not finish capture-date metadata scan", error));
  } catch (error) {
    if (error.status === 401) {
      galleryUser = null;
      return renderLogin();
    }
    console.error("Could not load the gallery", error);
    if (silent && photos.length) {
      galleryRefreshError = "Automatic refresh failed; showing the previous gallery.";
      const footer = document.querySelector(".gallery-footer");
      if (footer) footer.textContent = galleryRefreshError;
    } else {
      app.innerHTML = `<main class="shell"><div class="error">Could not load the gallery. Check your Cloudflare Worker logs and Google Drive configuration.</div><button class="btn" id="retry">Try again</button></main>`;
      document.querySelector("#retry").addEventListener("click", loadGallery);
    }
  } finally {
    galleryLoadInProgress = false;
  }
}
function openLightbox(index, items = photos) {
  currentIndex = index;
  visiblePhotos = items;
  renderLightbox();
}
function renderLightbox() {
  const p = visiblePhotos[currentIndex];
  if (!p) return;
  const favorited = featureData.favorites.some(item => item.file_id === p.id);
  const video = p.mimeType.startsWith("video/");
  const media = viewerMedia(p, false);
  const sourceHeight = Number(p.height) || 0;
  const qualityOptions = [1080, 720, 480]
    .filter(height => sourceHeight >= height)
    .map(height => `<option value="${height}">${height}p</option>`)
    .join("");
  const layer = document.createElement("div");
  layer.className = "lightbox";
  layer.innerHTML = `
    <div class="lightbox-top"><span>${currentIndex+1} of ${visiblePhotos.length}</span><div class="lightbox-actions"><button class="btn" id="rotate-media" type="button">Rotate 90°</button>${video && qualityOptions ? `<label class="video-quality"><span>Resolution</span><select id="video-quality"><option value="source">Highest (${sourceHeight}p)</option>${qualityOptions}</select></label>` : ""}<a class="btn" href="${mediaUrl(p)}?download=1" download="${escapeHtml(p.name)}">Download</a></div></div>
    <div class="lightbox-main"><button class="nav-btn" id="prev" aria-label="Previous">‹</button><div class="lightbox-media-frame">${media}<button class="mobile-lightbox-close" id="mobile-close-lightbox" type="button" aria-label="Close media"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button></div><button class="nav-btn" id="next" aria-label="Next">›</button></div>
    <div class="lightbox-bottom">
      <span>${escapeHtml(photoDateTimeLabel(p))} · ${escapeHtml(formatFileSize(p.sizeBytes))}</span>
      <div class="lightbox-feature-actions">
        <button class="btn" id="favorite-media" type="button" aria-pressed="${favorited}">${favorited ? "♥ Favorited" : "♡ Favorite"}</button>
      </div>
    </div>`;
  document.body.appendChild(layer);
  const release = watchViewerMedia(layer.querySelector(".lightbox-media-frame"));
  const opener = document.activeElement;
  app.inert = true;
  layer.setAttribute("role", "dialog");
  layer.setAttribute("aria-modal", "true");
  layer.setAttribute("aria-label", p.name);
  layer.querySelector("#mobile-close-lightbox").focus({ preventScroll: true });
  const close = () => {
    release();
    layer.remove();
    document.removeEventListener("keydown", onKey);
    app.inert = false;
    opener?.focus({ preventScroll: true });
  };
    const mediaElement = layer.querySelector(".lightbox-main img, .lightbox-main video");
    const rotationButton = layer.querySelector("#rotate-media");
    const applyRotation = () => {
      if (!mediaElement) return;
      const degrees = mediaRotations.get(p.id) || 0;
      mediaElement.style.transform = `rotate(${degrees}deg)`;
    };
    applyRotation();
    rotationButton?.addEventListener("click", () => {
      const degrees = ((mediaRotations.get(p.id) || 0) + 90) % 360;
      mediaRotations.set(p.id, degrees);
      applyRotation();
    });
    layer.querySelector("#video-quality")?.addEventListener("change", event => {
      if (!mediaElement) return;
      const selected = event.target.value;
      mediaElement.style.maxHeight = selected === "source" ? "" : `min(100%, ${selected}px)`;
    });
  const onKey = event => {
    if (event.key === "Escape") return close();
    if (event.target.matches("select,video,input")) return;
    if (event.key === "ArrowLeft") {
      close();
      currentIndex = (currentIndex - 1 + visiblePhotos.length) % visiblePhotos.length;
      renderLightbox();
    }
    if (event.key === "ArrowRight") {
      close();
      currentIndex = (currentIndex + 1) % visiblePhotos.length;
      renderLightbox();
    }
  };
  layer.querySelector("#mobile-close-lightbox").addEventListener("click", close);
  layer.querySelector("#prev").addEventListener("click", () => {
    close();
    currentIndex = (currentIndex - 1 + visiblePhotos.length) % visiblePhotos.length;
    renderLightbox();
  });
  layer.querySelector("#next").addEventListener("click", () => {
    close();
    currentIndex = (currentIndex + 1) % visiblePhotos.length;
    renderLightbox();
  });
  layer.querySelector("#favorite-media")?.addEventListener("click", async event => {
    try {
      const result = await api("/api/features", { method: "POST", body: JSON.stringify({ action: "favorite", fileId: p.id }) });
      await refreshFeatureData();
      event.target.setAttribute("aria-pressed", String(result.favorited));
      event.target.textContent = result.favorited ? "♥ Favorited" : "♡ Favorite";
      renderTimelineContent();
    } catch (error) { showGalleryToast(error.message); }
  });
  layer.addEventListener("click", event => {
    if (event.target !== layer) {
      if (event.target !== mediaElement || !mediaElement.matches("video")) return;
      const bounds = mediaElement.getBoundingClientRect();
      if (event.clientY >= bounds.bottom - 56) return;
    }
    close();
  });
  document.addEventListener("keydown", onKey);
}
(async function init() {
  let startupError = "";
  try {
    const me = await api("/api/me");
    if (me.authenticated) {
      galleryUser = me;
      await loadGallery();
      return;
    }
  } catch (error) {
    console.error("Could not check the current sign-in status", error);
    startupError = "Could not check sign-in status. Please try signing in again.";
  }
  const error = new URL(location.href).searchParams.get("error");
  const messages = {
    "auth-not-configured": "Google sign-in is not configured yet.",
    "not-authorized": "This Gmail account has not been approved by an administrator.",
    "sign-in-cancelled": "Google sign-in was cancelled.",
    "sign-in-failed": "Google sign-in could not be completed. Please try again."
  };
  if (error) {
    const cleanUrl = new URL(location.href);
    cleanUrl.searchParams.delete("error");
    history.replaceState(null, "", `${cleanUrl.pathname}${cleanUrl.search}`);
  }
  renderLogin(messages[error] || startupError, error === "not-authorized");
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
  if (galleryUser && document.visibilityState === "visible" && lastGalleryLoadAt < latestGalleryRefresh(Date.now())) {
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
document.addEventListener("visibilitychange", refreshGalleryIfDue);
