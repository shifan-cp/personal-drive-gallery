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
const AUTO_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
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
    headers: { ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers || {}) }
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
function renderLogin(message = "") {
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
          <p class="eyebrow">WELCOME BACK</p>
          <h2>Come on in</h2>
          <p class="login-hint">Sign in with an approved Gmail account to view this private family album.</p>
          <a class="primary google-signin" href="/auth/google">Continue with Google <span aria-hidden="true">→</span></a>
          <div class="status" role="alert">${escapeHtml(message)}</div>
        </section>
      </section>
    </main>`;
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
  if (!date || (photo.captureDateSource === "filename" && date === photo.capturedAt &&
    !photo.modifiedTime && !photo.driveCreatedAt)) return "Time unknown";
  return formatTimelineDate(date, { hour:"numeric", minute:"2-digit" });
}
function photoDateTimeLabel(photo) {
  const date = mediaTimelineDate(photo);
  if (!date) return "Date and time unknown";
  if (photo.captureDateSource === "filename" && date === photo.capturedAt &&
    !photo.modifiedTime && !photo.driveCreatedAt) {
    return `${dateLabel(date)} · time unknown (from filename)`;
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
  </div>`;
}
function renderTimelineContent() {
  const dateFilteredPhotos = filterPhotosByTimelineDate(
    photos,
    dateFilterType,
    dateFilterValues[dateFilterType] || ""
  );
  const mediaFilteredPhotos = filterPhotosByMediaType(dateFilteredPhotos, mediaFilterType);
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
                  <img class="photo-thumbnail" src="${mediaUrl(p, true)}" alt="" loading="lazy" />
                </span>
              </button>
              ${isVideo ? `<button class="hover-preview-button" type="button" aria-label="Preview ${escapeHtml(p.name)}">▶ Preview</button>` : ""}
              ${isVideo ? `<span class="hover-player-popup"><button class="hover-player-close" type="button" aria-label="Close preview"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button><video class="hover-video-preview" src="${mediaUrl(p)}" poster="${mediaUrl(p, true)}" playsinline preload="none" data-width="${p.width || 0}" data-height="${p.height || 0}"></video><a class="hover-player-download" href="${mediaUrl(p)}?download=1" download="${escapeHtml(p.name)}" aria-label="Download ${escapeHtml(p.name)}">Download</a></span>` : ""}
              <a class="card-download" href="${mediaUrl(p)}?download=1" download="${escapeHtml(p.name)}" aria-label="Download ${escapeHtml(p.name)}" title="Download"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11m0 0 4-4m-4 4-4-4M5 17v3h14v-3" /></svg></a>
            </div>
            <button class="photo-details" data-index="${index}" aria-label="Open ${escapeHtml(p.name)}">
              <span class="photo-name">${escapeHtml(p.name)}</span>
              <span class="photo-size">${escapeHtml(formatFileSize(p.sizeBytes))}</span>
              <time class="photo-time"${mediaTimelineDate(p) ? ` datetime="${escapeHtml(mediaTimelineDate(p))}"` : ""}>${escapeHtml(photoTimeLabel(p))}</time>
              ${p.likeCount > 0 ? `<span class="photo-like-count" aria-label="${p.likeCount} likes"><span aria-hidden="true">♥</span> ${p.likeCount}</span>` : ""}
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
      preview.pause();
      if (preview.readyState > 0) preview.currentTime = 0;
    };
    const openPreview = () => {
      document.querySelectorAll(".photo-card.hover-player-active").forEach(activeCard => {
        if (activeCard === card) return;
        activeCard.classList.remove("hover-player-active");
        const activePreview = activeCard.querySelector(".hover-video-preview");
        activePreview?.pause();
        if (activePreview?.readyState > 0) activePreview.currentTime = 0;
        const activeButton = activeCard.querySelector(".hover-preview-button");
        if (activeButton) activeButton.style.display = "";
      });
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
    document.addEventListener("click", event => {
      if (!card.classList.contains("hover-player-active")) return;
      if (popup?.contains(event.target) || previewButton?.contains(event.target)) return;
      closePreview();
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && card.classList.contains("hover-player-active")) {
        closePreview();
      }
    });
  });
  galleryContent.querySelectorAll(".photo, .photo-details").forEach(button => {
    const preview = button.querySelector(".hover-video-preview");
    button.addEventListener("click", () => {
      preview?.pause();
      openLightbox(Number(button.dataset.index), filteredPhotos);
    });
  });
}
function renderTimeline() {
  app.innerHTML = `<main class="shell">
    <header class="topbar">
      <div class="brand-lockup">
        <span class="brand-mark" aria-hidden="true"></span>
        <div><div class="brand">Little Moments</div><div class="brand-caption">A PRIVATE FAMILY ALBUM</div></div>
      </div>
      <div class="top-actions">
        ${galleryUser?.isAdmin ? '<button class="btn" id="manage-access">Manage access</button>' : ""}
        <button class="btn" id="refresh"><span aria-hidden="true">↻</span> Refresh</button>
        <button class="btn btn-quiet" id="logout">Sign out</button>
      </div>
    </header>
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
  document.querySelector("#logout").addEventListener("click", async () => {
    try { await api("/api/logout", { method:"POST", body:"{}" }); }
    finally {
      galleryUser = null;
      renderLogin();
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
    let data = { admins: [], viewers: [], activeCount: 0, deletedCount: 0 };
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
      while (queue.length) {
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
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, scanQueue));
  }
  writeCaptureDateCache(cache);
  dateScanFailureCount = failed;
  filenameDateFallbackCount = items.filter(photo =>
    photo.needsEmbeddedDate && photo.captureDateSource === "filename"
  ).length;
  embeddedDateFallbackCount = items.filter(photo =>
    photo.needsEmbeddedDate && photo.captureDateSource === "drive-created"
  ).length;
}
async function loadGallery(silent = false, refresh = false) {
  if (galleryLoadInProgress) return;
  galleryLoadInProgress = true;
  if (!silent) app.innerHTML = `<main class="shell"><div class="loading">Loading your private gallery…</div></main>`;
  try {
    const [data, likesData] = await Promise.all([
      api(refresh ? `/api/photos?refresh=1&_=${Date.now()}` : `/api/photos?_=${Date.now()}`),
      api("/api/likes")
    ]);
    const nextPhotos = data.photos || [];
    const likesByFileId = new Map(likesData.likes.map(like => [like.fileId, like]));
    photos = sortPhotosByMediaDate(nextPhotos).map(photo => {
      const like = likesByFileId.get(photo.id);
      return {
        ...photo,
        likeCount: like?.likeCount || 0,
        likedByMe: Boolean(like?.likedByMe)
      };
    });
    lastGalleryLoadAt = Date.now();
    galleryRefreshError = "";
    renderTimeline();
    resolveEmbeddedDates(nextPhotos, data.dateBatches || [], false).then(() => {
      photos = sortPhotosByMediaDate(nextPhotos).map(photo => {
        const like = likesByFileId.get(photo.id);
        return {
          ...photo,
          likeCount: like?.likeCount || 0,
          likedByMe: Boolean(like?.likedByMe)
        };
      });
      renderTimelineContent();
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
  const video = p.mimeType.startsWith("video/");
  const media = video
    ? `<video src="${mediaUrl(p)}" controls autoplay playsinline></video>`
    : `<img src="${mediaUrl(p)}" alt="${escapeHtml(p.name)}" />`;
  const sourceHeight = Number(p.height) || 0;
  const qualityOptions = [1080, 720, 480]
    .filter(height => sourceHeight >= height)
    .map(height => `<option value="${height}">${height}p</option>`)
    .join("");
  const layer = document.createElement("div");
  layer.className = "lightbox";
  layer.innerHTML = `
    <div class="lightbox-top"><span>${currentIndex+1} of ${visiblePhotos.length}</span><div class="lightbox-actions"><button class="btn lightbox-like" id="like-media" type="button" aria-label="${p.likedByMe ? "Unlike" : "Like"} media" aria-pressed="${p.likedByMe}"><span class="like-heart" aria-hidden="true">♥</span><span class="lightbox-like-count">${p.likeCount}</span></button><button class="btn" id="rotate-media" type="button">Rotate 90°</button>${video && qualityOptions ? `<label class="video-quality"><span>Resolution</span><select id="video-quality"><option value="source">Highest (${sourceHeight}p)</option>${qualityOptions}</select></label>` : ""}<a class="btn" href="${mediaUrl(p)}?download=1" download="${escapeHtml(p.name)}">Download</a><span class="like-status" id="like-status" aria-live="polite"></span></div></div>
    <div class="lightbox-main"><button class="nav-btn" id="prev" aria-label="Previous">‹</button><div class="lightbox-media-frame">${media}<button class="mobile-lightbox-close" id="mobile-close-lightbox" type="button" aria-label="Close media"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button></div><button class="nav-btn" id="next" aria-label="Next">›</button></div>
    <div class="lightbox-bottom">${escapeHtml(photoDateTimeLabel(p))} · ${escapeHtml(formatFileSize(p.sizeBytes))}</div>`;
  document.body.appendChild(layer);
  const close = () => { layer.remove(); document.removeEventListener("keydown", onKey); };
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
      mediaElement.style.maxHeight = selected === "source" ? "78vh" : `${selected}px`;
    });
  const likeButton = layer.querySelector("#like-media");
  likeButton.addEventListener("click", async () => {
    if (likeButton.disabled) return;
    likeButton.disabled = true;
    const likeStatus = layer.querySelector("#like-status");
    try {
      const response = await api(`/api/likes/${encodeURIComponent(p.id)}`, {
        method: p.likedByMe ? "DELETE" : "PUT"
      });
      p.likeCount = response.likeCount;
      p.likedByMe = response.likedByMe;
      if (likeStatus) likeStatus.textContent = "";
      renderTimelineContent();
      likeButton.setAttribute("aria-pressed", String(p.likedByMe));
      likeButton.setAttribute("aria-label", `${p.likedByMe ? "Unlike" : "Like"} media`);
      layer.querySelector(".lightbox-like-count").textContent = String(p.likeCount);
      likeButton.disabled = false;
    } catch (error) {
      console.error("Could not update media like", error);
      if (likeStatus) likeStatus.textContent = error instanceof Error ? error.message : "Could not update like.";
      likeButton.disabled = false;
    }
  });
  const onKey = event => {
    if (event.key === "Escape") close();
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
  if (error) history.replaceState(null, "", location.pathname);
  renderLogin(messages[error] || startupError);
})();

setInterval(() => {
  if (document.visibilityState === "visible" && Date.now() - lastGalleryLoadAt >= AUTO_REFRESH_INTERVAL_MS) {
    loadGallery(true);
  }
}, AUTO_REFRESH_INTERVAL_MS);
document.addEventListener("visibilitychange", () => {
  if (
    document.visibilityState === "visible" &&
    lastGalleryLoadAt &&
    Date.now() - lastGalleryLoadAt >= AUTO_REFRESH_INTERVAL_MS
  ) loadGallery(true);
});
