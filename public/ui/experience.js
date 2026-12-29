const profiles = {
  lite: { name: "Lite", limit: 48, concurrency: 2, margin: 60 },
  balanced: { name: "Balanced", limit: 96, concurrency: 4, margin: 180 },
  full: { name: "Full", limit: 160, concurrency: 6, margin: 320 }
};

export function chooseProfile(mode, device) {
  if (mode === "lite" || mode === "full") return profiles[mode];
  const { deviceMemory: ram, hardwareConcurrency: cores, connection } = device;
  if (connection?.saveData || ["slow-2g", "2g", "3g"].includes(connection?.effectiveType) ||
      (ram && ram <= 4) || (cores && cores <= 4)) return profiles.lite;
  if (ram >= 8 || cores >= 8) return profiles.full;
  return profiles.balanced;
}

const choices = {
  theme: { system: "System", light: "Light", dark: "Dark" },
  performance: { auto: "Auto · " + chooseProfile("auto", globalThis.navigator || {}).name, lite: "Lite", full: "Full" }
};

function preference(key) {
  let saved;
  try { saved = localStorage.getItem("moments-" + key); } catch {}
  return Object.keys(choices[key]).includes(saved) ? saved : Object.keys(choices[key])[0];
}

let theme = preference("theme");
let mode = preference("performance");
export let profile = chooseProfile(mode, globalThis.navigator || {});

export function settings(includePerformance = true) {
  function field(key, label, value) {
    return `<label>${label}<select data-setting="${key}">${Object.entries(choices[key]).map(
      ([id, title]) => `<option value="${id}"${value === id ? " selected" : ""}>${title}</option>`
    ).join("")}</select></label>`;
  }
  return `<div class="preferences">${field("theme", "Appearance", theme)}
    ${includePerformance ? field("performance", "Performance", mode) +
      "<small>Lite loads fewer photos at a time and uses smaller previews.</small>" : ""}
  </div>`;
}

export function setupExperience(onProfileChange) {
  const system = matchMedia("(prefers-color-scheme: dark)");
  function apply() {
    const dark = theme === "system" ? system.matches : theme === "dark";
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.documentElement.dataset.performance = profile.name.toLowerCase();
    document.querySelector('meta[name="theme-color"]').content = dark ? "#11121b" : "#fafafd";
  }
  apply();
  if (system.addEventListener) system.addEventListener("change", apply);
  else system.addListener?.(apply);
  document.addEventListener("change", event => {
    const key = event.target.dataset?.setting;
    if (key !== "theme" && key !== "performance") return;
    const previous = profile;
    const value = event.target.value;
    if (key === "theme") theme = value;
    else profile = chooseProfile(mode = value, navigator);
    try { localStorage.setItem("moments-" + key, value); } catch {}
    apply();
    if (profile !== previous) onProfileChange();
  });
}
