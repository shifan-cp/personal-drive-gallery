import { formatFileSize } from "./timeline-dates.js";

export function qualityLabels({exact,files:[a,b]}) {
  if (exact) return ["Same quality","Same quality"];
  const pixels = a.width*a.height, other = b.width*b.height;
  if (!pixels || !other || pixels===other) {
    if (a.bytes && b.bytes && a.bytes!==b.bytes) {
      const sizes = ["Larger file","Smaller file"];
      return a.bytes>b.bytes ? sizes : sizes.reverse();
    }
    return ["Compare original","Compare original"];
  }
  const labels = ["Higher resolution","Lower resolution"];
  return pixels>other ? labels : labels.reverse();
}

export function showDuplicates({api,escapeHtml,createAdminOverlay,showGalleryToast}) {
  const overlay = createAdminOverlay();
  overlay.innerHTML = `<section class="admin-panel duplicate-panel" role="dialog" aria-modal="true" aria-labelledby="duplicate-title">
    <header class="admin-heading"><h2 id="duplicate-title">Duplicate review</h2><button class="btn" id="done-review">Close</button></header>
    <p class="subtle">Check both originals before deleting anything in Drive. Video review also shows clips with similar timing. Play both before deciding which to keep.</p>
    <label>Show <select id="pair-type"><option value="all">Exact and visual matches</option><option value="video-days">Videos within 7 days</option><option value="video">Video review · visual and timing matches within 7 days</option></select></label>
    <div class="duplicate-actions"><button class="btn" id="reload-pairs">Reload list</button>
    <button class="btn" id="undo-pair" hidden>Undo last dismissal</button></div>
    <p role="status"></p><div id="pairs"></div>
    <footer class="duplicate-actions"><button class="btn" id="prev-pairs" hidden>Previous</button><button class="btn" id="next-pairs" hidden>Next</button></footer>
    </section>`;
  const $ = selector => overlay.querySelector(selector);
  const panel = $(".duplicate-panel"), list = $("#pairs"), status = $("[role=status]");
  const opener = document.activeElement;
  const close = () => { overlay.remove(); opener?.focus({preventScroll:true}); };
  $("#done-review").onclick = close;
  $("#done-review").focus();
  overlay.onkeydown = event => { if (event.key==="Escape") close(); };
  let offset = 0, last, busy=false, previous;
  function card(file,label) {
    const id = encodeURIComponent(file.id);
    const info = [file.width && file.height ? file.width+" × "+file.height : "Unknown resolution",
      file.bytes ? formatFileSize(file.bytes) : "", file.duration ? (file.duration/1000).toFixed(3)+" s" : ""];
    return `<div class="duplicate-file">
      <img loading="lazy" src="/api/thumbnail/${id}" alt="Preview unavailable">
      ${file.type?.startsWith("video/")?`<button class="btn play-clip">Play video</button>`:""}
      <strong>${label}</strong><span class="subtle">${escapeHtml(info.filter(Boolean).join(" · "))}</span>
      ${file.day && file.day!=="0000-00-00" ? `<time>${escapeHtml(file.day)}</time>` : ""}
      <span class="duplicate-name">${escapeHtml(file.name)}</span>
      <button class="btn copy-name">Copy filename</button>
      <a href="https://drive.google.com/file/d/${id}/view" target="_blank" rel="noopener noreferrer">Open in Drive ↗</a>
    </div>`;
  }
  async function load(start,action,files,background=false) {
    if (busy || (background && list.querySelector("video"))) return;
    busy=true;
    $("#pair-type").disabled=true;
    if (!background) status.textContent="Checking the gallery index…";
    try {
      if (action) {
        await api("/api/admin/duplicates",{method:"POST",body:JSON.stringify({action,files})});
        last = action==="exclude" ? files : null;
        $("#undo-pair").hidden = !last;
      }
      const type=$("#pair-type").value;
      const data = await api("/api/admin/duplicates?offset="+start+"&type="+type);
      const {stats,pairs,more} = data;
      const samePage = offset===start;
      offset=start;
      status.textContent = type==="video-days" ? data.totalPairs+" pairs · Same day to 7 days apart (IST) · Duration difference up to 0.100 s. Compare both videos before deleting." :
        type==="video" ? stats.videoPreviews+" of "+stats.videos+" video previews checked. Timing alone cannot confirm a duplicate." : stats.indexed+" of "+stats.total+" files indexed · "+stats.pending+
        " previews queued · "+stats.deferred+" previews unavailable. Changes appear after a completed Drive sync.";
      const snapshot = JSON.stringify(pairs);
      if (background && previous===snapshot && more===!$("#next-pairs").hidden) return;
      previous=snapshot;
      list.innerHTML = pairs.map(pair=>{
        const labels=qualityLabels(pair);
        return `<article><h3>${pair.exact?"Identical content":pair.timingOnly?"Similar timing only":"Similar previews"}</h3>
          ${pair.daysApart != null ? `<p>${pair.daysApart===0?"Same day":pair.daysApart===1?"1 day apart":pair.daysApart+" days apart"} · ${Math.abs(pair.files[0].duration-pair.files[1].duration)} ms difference</p>` : ""}
          <div class="duplicate-grid">${pair.files.map((file,i)=>card(file,labels[i])).join("")}</div>
          <button class="btn exclude">Not a duplicate</button></article>`;
      }).join("") || `<p>${start?"No more pairs.":"No matches in the files checked so far."}</p>`;
      list.querySelectorAll("article").forEach((row,i)=>{
        const {files}=pairs[i];
        row.querySelectorAll(".duplicate-file").forEach((card,j)=>{
          const play=card.querySelector(".play-clip");
          if (!play) return;
          play.onclick=()=>{
            const video=document.createElement("video");
            video.controls=true;
            video.playsInline=true;
            video.src="/api/media/"+encodeURIComponent(files[j].id);
            video.onplay=()=>list.querySelectorAll("video").forEach(other=>{
              if (other!==video) other.pause();
            });
            card.querySelector("img").replaceWith(video);
            play.remove();
            video.play().catch(()=>showGalleryToast("Use the video controls or open the file in Drive."));
          };
        });
        row.querySelector(".exclude").onclick=()=>load(offset,"exclude",files.map(({id,version})=>({id,version})));
        row.querySelectorAll(".copy-name").forEach((button,j)=>{
          button.onclick=async()=>{
            try { await navigator.clipboard.writeText(files[j].name); showGalleryToast("Filename copied."); }
            catch { showGalleryToast("Select the filename to copy it manually."); }
          };
        });
      });
      $("#prev-pairs").hidden=!offset;
      $("#next-pairs").hidden=!more;
      if (!samePage) panel.scrollTop=overlay.scrollTop=0;
    } catch(error) { status.textContent=error.message; }
    finally { busy=false; $("#pair-type").disabled=false; }
  }
  $("#reload-pairs").onclick=()=>load(0);
  $("#pair-type").onchange=()=>load(0);
  $("#prev-pairs").onclick=()=>load(Math.max(0,offset-12));
  $("#next-pairs").onclick=()=>load(offset+12);
  $("#undo-pair").onclick=()=>load(offset,"undo",last);
  load(0);
  const timer=setInterval(()=>{
    if (!overlay.isConnected) return clearInterval(timer);
    if (!document.hidden) load(offset,null,null,true);
  },300000);
}
