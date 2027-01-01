import { applyScheme, getStoredScheme, setStoredScheme } from '../shared/theme.js';
import { DEFAULT_PANEL, getAccount, startPairing, claimPairing, refreshAccount, disconnect, setSendVitals, panelUrl, validPanel } from '../shared/account.js';

const optionsOverlayNode = document.getElementById('overlay');
const optionsConsoleLoggingNode = document.getElementById('consoleLogging');
const optionsNoBadgeAnimation = document.getElementById('noBadgeAnimation');
const optionsUserTimingNode = document.getElementById('userTiming');
const optionsPreferPhoneFieldNode = document.getElementById('preferPhoneField');
const optionsSaveBtn = document.getElementById('save');
const optionsStatus = document.getElementById('status');
const themeRadios = document.querySelectorAll('input[name="theme"]');
const themeHint = document.getElementById('theme-hint');
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

let statusTimeout = null;

/**
 * Names the scheme "System" currently resolves to, so the choice is unambiguous.
 */
function updateThemeHint() {
  if (!themeHint) return;
  const current = systemDark.matches ? 'dark' : 'light';
  themeHint.textContent = `System is currently ${current}. Applies right away to the popup and the side panel.`;
}

function checkThemeRadio(scheme) {
  themeRadios.forEach(radio => {
    radio.checked = radio.value === scheme;
  });
}

/**
 * Three explicit states (system, light, dark); the change is stored at once and
 * shared with the popup through chrome.storage.sync.
 */
async function initTheme() {
  const scheme = await getStoredScheme();
  applyScheme(scheme);
  checkThemeRadio(scheme);
  updateThemeHint();

  themeRadios.forEach(radio => {
    radio.addEventListener('change', () => {
      if (radio.checked) setStoredScheme(radio.value);
    });
  });

  systemDark.addEventListener('change', updateThemeHint);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || !('darkMode' in changes)) return;
    const value = changes.darkMode.newValue;
    const scheme = value === true ? 'dark' : value === false ? 'light' : 'light dark';
    applyScheme(scheme);
    checkThemeRadio(scheme);
  });
}

/**
 * Save options to Chrome storage
 */
function saveOptions() {
  optionsSaveBtn.disabled = true;
  chrome.storage.sync.set({
    enableOverlay: optionsOverlayNode.checked,
    debug: optionsConsoleLoggingNode.checked,
    userTiming: optionsUserTimingNode.checked,
    preferPhoneField: optionsPreferPhoneFieldNode.checked,
    noBadgeAnimation: optionsNoBadgeAnimation.checked,
  }, () => {
    optionsSaveBtn.disabled = false;
    // Let the user know the options were saved.
    optionsStatus.textContent = 'Options saved';
    optionsStatus.classList.add('visible');
    clearTimeout(statusTimeout);
    statusTimeout = setTimeout(() => {
      optionsStatus.classList.remove('visible');
    }, 1500);
  });
}

/**
 * Restores checkbox state using the preferences stored in chrome.storage
 */
function restoreOptions() {
  chrome.storage.sync.get({
    enableOverlay: false,
    debug: false,
    userTiming: false,
    preferPhoneField: false,
    noBadgeAnimation: false,
  }, ({enableOverlay, debug, userTiming, preferPhoneField, noBadgeAnimation}) => {
    optionsOverlayNode.checked = enableOverlay;
    optionsConsoleLoggingNode.checked = debug;
    optionsUserTimingNode.checked = userTiming;
    optionsPreferPhoneFieldNode.checked = preferPhoneField;
    optionsNoBadgeAnimation.checked = noBadgeAnimation;
  });
}

// ---------- Account ----------

const accountNote = document.getElementById('account-note');
const accountStates = {
  off: document.getElementById('account-off'),
  pending: document.getElementById('account-pending'),
  on: document.getElementById('account-on'),
};
const sendVitalsNode = document.getElementById('sendVitals');
const panelUrlNode = document.getElementById('panelUrl');
let pairingTimer = null;
let pairingRun = 0; // changes when a connection attempt is cancelled or replaced: the old one stops

function showAccountState(name) {
  Object.entries(accountStates).forEach(([key, node]) => { node.hidden = key !== name; });
  panelUrlNode.disabled = name !== 'off'; // the panel cannot change under a connection
}

async function showAccount(account) {
  clearTimeout(pairingTimer);
  if (!account) return showAccountState('off');
  document.getElementById('account-email').textContent = account.email;
  const count = account.sites.length;
  document.getElementById('account-sites').textContent = count === 0
    ? 'You follow no sites yet.'
    : `You follow ${count} ${count === 1 ? 'site' : 'sites'}: ${account.sites.map(site => site.name || new URL(site.url).hostname).join(', ')}.`;
  document.getElementById('account-panel').href = validPanel(account.panel || '') || await panelUrl();
  sendVitalsNode.checked = account.sendVitals !== false;
  showAccountState('on');
}

// A name the user will recognise in the list of connected browsers of the account.
function browserName() {
  const agent = navigator.userAgent;
  const browser = /Edg\//.test(agent) ? 'Edge' : /OPR\//.test(agent) ? 'Opera' : 'Chrome';
  const system = /Mac/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows' : /CrOS/.test(agent) ? 'ChromeOS' : /Linux/.test(agent) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser;
}

async function connectAccount() {
  const button = document.getElementById('account-connect');
  const mine = ++pairingRun;
  clearTimeout(pairingTimer);
  button.disabled = true;
  accountNote.textContent = '';
  try {
    const pairing = await startPairing(browserName());
    document.getElementById('account-code').textContent = `${pairing.code.slice(0, 4)}-${pairing.code.slice(4)}`;
    document.getElementById('account-open').href = pairing.url;
    showAccountState('pending');

    // Ask every few seconds whether the user approved, until the pairing expires.
    const deadline = Date.now() + pairing.expiresIn * 1000;
    const check = async () => {
      try {
        const account = await claimPairing(pairing);
        if (mine !== pairingRun) {
          if (account) await disconnect(); // cancelled while the answer was on its way
          return;
        }
        if (account) {
          accountNote.textContent = 'Connected.';
          return showAccount(account);
        }
        if (Date.now() > deadline) throw new Error('The connection was not approved in time. Try again.');
        pairingTimer = setTimeout(check, 3000);
      } catch (e) {
        if (mine !== pairingRun) return;
        accountNote.textContent = e.message;
        showAccountState('off');
      }
    };
    pairingTimer = setTimeout(check, 3000);
  } catch (e) {
    accountNote.textContent = e.message;
  } finally {
    button.disabled = false;
  }
}

async function initAccount() {
  panelUrlNode.placeholder = DEFAULT_PANEL;
  // The code is copied on the way to the panel, where it has to be typed.
  document.getElementById('account-open').addEventListener('click', () => {
    navigator.clipboard?.writeText(document.getElementById('account-code').textContent).catch(() => {});
  });
  const { panelUrl: custom } = await chrome.storage.local.get({ panelUrl: '' });
  panelUrlNode.value = custom;
  // Saved when the field is left: connecting reads it from storage.
  panelUrlNode.addEventListener('change', () => {
    const value = panelUrlNode.value.trim();
    const origin = value ? validPanel(value) : '';
    if (value && !origin) {
      accountNote.textContent = 'The panel address must be https://webvitals.vantag.dev or one on this computer (localhost).';
      return;
    }
    accountNote.textContent = '';
    panelUrlNode.value = origin;
    chrome.storage.local.set({ panelUrl: origin });
  });

  document.getElementById('account-connect').addEventListener('click', connectAccount);
  document.getElementById('account-cancel').addEventListener('click', () => {
    pairingRun++;
    clearTimeout(pairingTimer);
    accountNote.textContent = '';
    showAccountState('off');
  });
  document.getElementById('account-disconnect').addEventListener('click', async () => {
    await disconnect();
    accountNote.textContent = 'Disconnected. What was already sent stays in your account.';
    showAccount(null);
  });
  sendVitalsNode.addEventListener('change', () => setSendVitals(sendVitalsNode.checked));

  // Show what is stored at once, then what the panel says now (the sites may have changed,
  // or this browser may have been disconnected from the account).
  const stored = await getAccount();
  await showAccount(stored);
  // Opened from the popup's "Connect account": start at once.
  if (!stored && location.hash === '#connect') {
    document.getElementById('account').scrollIntoView();
    connectAccount();
  }
  if (stored) {
    try {
      const fresh = await refreshAccount();
      if (!fresh) accountNote.textContent = 'This browser was disconnected from the account.';
      await showAccount(fresh);
    } catch (e) {
      accountNote.textContent = e.message;
    }
  }
}

initTheme();
initAccount();
restoreOptions();
optionsSaveBtn.addEventListener('click', saveOptions);
