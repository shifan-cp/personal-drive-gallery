import AVPlayer from "./player/avplayer.js";

function decoder(type, id) {
  const byCodec = { 27: "h264", 173: "hevc", 86018: "aac" };
  const name = type === "resampler" ? "resample"
    : type === "stretchpitcher" ? "stretchpitch"
    : id >= 65536 && id <= 65572 ? "pcm" : byCodec[id];
  if (name) return new URL("./player/" + name + ".wasm", import.meta.url).href;
}

export async function playMovie(host, url, signal, rotation = () => 0) {
  if (signal.aborted) return;
  host.replaceChildren();
  const player = new AVPlayer({
    container: host,
    getWasm: decoder,
    checkUseMSE: () => false,
    enableWebGPU: false,
    ui: { hasFolder: false, hasHeader: false },
  });
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    player.destroy().catch(() => {});
  };
  const fail = () => {
    if (stopped) return;
    stop();
    host.parentElement?.classList.add("media-unavailable");
  };
  signal.addEventListener("abort", stop, { once: true });
  host.addEventListener("rotate", e => player.setRotate(e.detail), { signal });
  player.on("error", fail);
  try {
    await player.load(new URL(url, location.href).href, { ext: "mov" });
    if (stopped) return;
    // iPhone videos can have a spatial audio track before their AAC soundtrack.
    const audio = player.getStreams().find(s => s.codecparProxy.codecId === 86018);
    if (audio && player.getSelectedAudioStreamId() !== audio.id) await player.selectAudio(audio.id);
    if (stopped) return;
    if (rotation()) player.setRotate(rotation());
    await player.play();
    if (!stopped && player.isSuspended()) {
      const resume = document.createElement("button");
      resume.type = "button";
      resume.className = "tap-play";
      resume.textContent = "▶ Play with sound";
      resume.addEventListener("click", async () => {
        try {
          await player.resume();
          if (!player.isSuspended()) resume.remove();
        } catch {
          fail();
        }
      }, { signal });
      player.on("audioContextRunning", () => resume.remove());
      host.appendChild(resume);
    }
  } catch {
    fail();
  }
}
