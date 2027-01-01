// Applies the stored colour-scheme override before first paint, so the page
// never flashes the wrong theme. Loaded as a classic, blocking script right
// after <meta name="color-scheme">. chrome.storage.sync stays the source of
// truth; this localStorage copy only exists because it can be read synchronously.
(() => {
  // The manifest opens the toolbar popup with ?view=popup (760px wide) and the
  // side panel with ?view=panel (fluid). Without the parameter, popup.js decides.
  const view = new URLSearchParams(location.search).get('view');
  if (view === 'popup' || view === 'panel') {
    document.documentElement.classList.add(`is-${view}`);
  }

  try {
    const scheme = localStorage.getItem('color-scheme');
    if (scheme === 'light' || scheme === 'dark') {
      document.querySelector('meta[name="color-scheme"]').content = scheme;
    }
  } catch (_e) {
    // Storage blocked: follow the system preference.
  }
})();
