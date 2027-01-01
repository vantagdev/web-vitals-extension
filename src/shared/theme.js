// Colour-scheme override shared by the popup and the options page.
//
// Storage model (chrome.storage.sync key `darkMode`, kept for compatibility):
//   true  -> pinned dark
//   false -> pinned light
//   absent / null -> follow the system preference
// A localStorage copy (`color-scheme`) is read by theme-init.js before first paint.

const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

function schemeFromStored(darkMode) {
  if (darkMode === true) return 'dark';
  if (darkMode === false) return 'light';
  return 'light dark';
}

export function applyScheme(scheme) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.content = scheme;

  try {
    if (scheme === 'light' || scheme === 'dark') {
      localStorage.setItem('color-scheme', scheme);
    } else {
      localStorage.removeItem('color-scheme');
    }
  } catch (_e) {
    // The theme still applies for this page even if it cannot be cached.
  }
}

export function getStoredScheme() {
  return new Promise(resolve => {
    chrome.storage.sync.get({ darkMode: null }, ({ darkMode }) => {
      resolve(schemeFromStored(darkMode));
    });
  });
}

export function setStoredScheme(scheme) {
  applyScheme(scheme);
  if (scheme === 'dark' || scheme === 'light') {
    return chrome.storage.sync.set({ darkMode: scheme === 'dark' });
  }
  return chrome.storage.sync.remove('darkMode');
}

export function renderedScheme() {
  const content = document.querySelector('meta[name="color-scheme"]')?.content;
  if (content === 'light' || content === 'dark') return content;
  return systemDark.matches ? 'dark' : 'light';
}

// Two-state toggle: switch to the opposite of what is on screen. If that
// matches the system preference, drop the override instead of pinning it.
export function toggleScheme() {
  const target = renderedScheme() === 'dark' ? 'light' : 'dark';
  const system = systemDark.matches ? 'dark' : 'light';
  return setStoredScheme(target === system ? 'light dark' : target);
}

// Sync from storage, and keep every open extension page in step.
export async function initScheme() {
  applyScheme(await getStoredScheme());

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && 'darkMode' in changes) {
      applyScheme(schemeFromStored(changes.darkMode.newValue));
    }
  });
}
