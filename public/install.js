let pending;
const help = document.querySelector("#install-help");

function instructions() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) {
    return "Tap Share, then Add to Home Screen and Add. If that option is missing, open this page in Safari and try again.";
  }
  if (/Android/.test(ua)) {
    if (/Firefox\//.test(ua)) {
      return "Open Firefox’s ⋮ menu and tap Install. Choose Add automatically or drag the icon to your home screen. If you only see Add to Home screen, you can use it to create a shortcut.";
    }
    return "Open your browser menu and look for Install app or Add to Home screen. Confirm the installation if offered. If neither appears, open this page directly in Chrome or Firefox. Some browsers only offer a shortcut.";
  }
  return "Look for an install icon in the address bar or an install option in the browser menu. On Mac, try Safari’s File menu and choose Add to Dock. If installation is unavailable, bookmark this page or open it in Chrome or Edge.";
}

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  pending = event;
});
window.addEventListener("appinstalled", () => {
  pending = null;
  document.documentElement.classList.add("app-installed");
  if (help.open) help.close();
});
if (navigator.standalone) document.documentElement.classList.add("app-installed");

document.addEventListener("click", async event => {
  if (!event.target.closest("[data-install]")) return;
  if (pending) {
    const request = pending;
    pending = null;
    try {
      await request.prompt();
      return;
    } catch {
      // The browser may have withdrawn the offer since page load.
    }
  }
  help.querySelector("p").textContent = instructions();
  if (typeof help.showModal === "function") {
    help.showModal();
  } else {
    window.alert(help.querySelector("p").textContent);
  }
});
