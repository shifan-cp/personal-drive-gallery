import { formatFileSize } from "./timeline-dates.js";
import { validateUploadBatch } from "./upload-validation.js";

let active;
export function closeUpload() {
  active?.();
}

export function showUploadPanel({ api, refreshFromDrive, showGalleryToast }) {
  const overlay = document.createElement("div");
  overlay.className = "admin-overlay";
  overlay.innerHTML = `<section class="admin-panel upload-panel" role="dialog" aria-modal="true" aria-labelledby="upload-title">
    <header class="admin-heading">
      <h2 id="upload-title">Add to album</h2>
      <button class="btn btn-quiet" id="close-upload" type="button">Close</button>
    </header>
    <form id="drive-upload-form">
      <label class="file-drop">
        <svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M3 15v3a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-3"/></svg>
        <strong id="picker-label">Choose photos and videos</strong>
        <span class="subtle"><span class="drop-hint">Or drop files here · </span>Up to 1 GB per upload</span>
        <input id="drive-upload-file" aria-label="Choose photos and videos" name="file" type="file" accept="image/*,video/*" multiple required />
      </label>
      <p class="selection" role="status"></p>
      <div class="upload-progress" id="upload-progress" hidden>
        <progress id="upload-progress-bar" aria-label="Upload progress" max="100" value="0"></progress>
        <span id="upload-progress-text" role="status">0%</span>
      </div>
      <button class="primary" type="submit" disabled>Upload</button>
    </form>
  </section>`;
  const opener = document.activeElement;
  const app = document.querySelector("#app");
  document.body.appendChild(overlay);
  app.inert = true;
  const closeButton = overlay.querySelector("#close-upload");
  const input = overlay.querySelector("#drive-upload-file");
  const submit = overlay.querySelector('button[type="submit"]');
  const selection = overlay.querySelector(".selection");
  const drop = overlay.querySelector(".file-drop");
  input.focus();
  let controller;
  const dismiss = () => {
    controller?.abort();
    overlay.remove();
    app.inert = false;
    opener?.focus({ preventScroll:true });
    active = null;
  };
  active = dismiss;
  const close = () => {
    if (controller) {
      controller.abort();
      return;
    }
    dismiss();
  };
  overlay.addEventListener("click", event => { if (event.target === overlay) close(); });
  overlay.querySelector("#close-upload").addEventListener("click", close);
  let completed = 0;
  let pendingUpload = null;
  overlay.addEventListener("keydown", event => {
    if (event.key === "Escape") close();
    if (event.key !== "Tab") return;
    const last = !submit.disabled ? submit : !input.disabled ? input : closeButton;
    if ((event.shiftKey && event.target === closeButton) || (!event.shiftKey && event.target === last)) {
      event.preventDefault();
      (event.shiftKey ? last : closeButton).focus();
    }
  });
  overlay.addEventListener("dragover", event => {
    event.preventDefault();
    drop.classList.toggle("dragging", !controller);
  });
  overlay.addEventListener("dragleave", event => {
    if (!overlay.contains(event.relatedTarget)) drop.classList.remove("dragging");
  });
  overlay.addEventListener("drop", event => {
    event.preventDefault();
    drop.classList.remove("dragging");
    if (controller || !event.dataTransfer.files.length) return;
    input.files = event.dataTransfer.files;
    input.dispatchEvent(new Event("change"));
  });
  input.addEventListener("change", () => {
    const files = Array.from(input.files);
    submit.disabled = true;
    selection.classList.remove("invalid");
    selection.textContent = "";
    overlay.querySelector("#picker-label").textContent = files.length ? "Change selection" : "Choose photos and videos";
    if (files.length) {
      try {
        const total = validateUploadBatch(files);
        const label = files.length === 1 ? files[0].name : files.length + " files selected";
        selection.textContent = label + " · " + formatFileSize(total);
        submit.disabled = false;
      } catch (error) {
        selection.textContent = error.message;
        selection.classList.add("invalid");
      }
    }
    completed = 0;
    pendingUpload = null;
    overlay.querySelector("#upload-progress").hidden = true;
    overlay.querySelector("#upload-progress-bar").value = 0;
    overlay.querySelector("#upload-progress-text").textContent = "0%";
    overlay.querySelector('button[type="submit"]').textContent = "Upload";
  });
  overlay.querySelector("#drive-upload-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (controller) return;
    const files = Array.from(input.files);
    let total;
    try { total = validateUploadBatch(files); }
    catch (error) { showGalleryToast(error.message); return; }
    let uploaded = files.slice(0, completed).reduce((sum, file) => sum + file.size, 0);
    input.disabled = true;
    submit.disabled = true;
    controller = new AbortController();
    const { signal } = controller;
    closeButton.textContent = "Pause";
    closeButton.focus();
    const progress = overlay.querySelector("#upload-progress");
    const progressBar = overlay.querySelector("#upload-progress-bar");
    const progressText = overlay.querySelector("#upload-progress-text");
    progress.hidden = false;
    progressText.textContent = "Checking upload...";
    try {
      for (; completed < files.length; completed++) {
        const file = files[completed];
        let offset = 0;
        if (pendingUpload) {
          // The last response may have been lost after Drive accepted the bytes.
          const status = await api("/api/upload/status?uploadId=" + encodeURIComponent(pendingUpload), { signal, cache: "no-store" });
          if (status.status === "failed") pendingUpload = null;
          else if (status.status === "complete") offset = file.size;
          else if (status.status === "uploading" && status.uploaded_bytes < file.size) offset = status.uploaded_bytes;
          else throw new Error("Upload status could not be confirmed. Please retry.");
        }
        if (!pendingUpload) {
          const started = await api("/api/upload/start", {
            signal, method: "POST",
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
            signal, method: "PUT",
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
      if (signal.aborted) throw new DOMException("Upload paused", "AbortError");
      controller = null;
      dismiss();
      showGalleryToast("Upload complete. Updating the album…");
      const refreshed = await refreshFromDrive("upload");
      if (refreshed) showGalleryToast("Upload complete. Album refreshed.");
    } catch (error) {
      controller = null;
      if (!overlay.isConnected) return;
      closeButton.textContent = "Close";
      input.disabled = false;
      submit.disabled = false;
      submit.focus();
      if (signal.aborted) {
        progressText.textContent = "Paused. Resume to check progress with Drive.";
        submit.textContent = "Resume";
        return;
      }
      progressText.textContent = completed + " of " + files.length + " uploaded. Retry to continue.";
      submit.textContent = "Retry";
      showGalleryToast(error.message);
    }
  });
}
