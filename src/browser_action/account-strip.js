// The line under the tabs that links the extension with the user's account on the panel:
// an invitation to connect, or, once connected, whether the site in the current tab is
// followed, with a button to follow it or a link to its report.

import { getAccount, refreshAccount, followSite, followedSite, validPanel, DEFAULT_PANEL } from '../shared/account.js';

const strip = document.getElementById('account-strip');
const text = document.getElementById('account-strip-text');
const action = document.getElementById('account-strip-action');
const link = document.getElementById('account-strip-link');
const hide = document.getElementById('account-strip-hide');
const FRESH = 5 * 60 * 1000; // the list of sites is read again when older than this

let drawing = 0;
let following = false; // a "Follow this site" request is on its way

async function currentPage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    const url = new URL(tab.url);
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

function show(words, { button, onclick, href, label, canHide = false } = {}) {
  text.textContent = words;
  action.hidden = !button;
  action.disabled = following;
  action.textContent = button || '';
  action.onclick = onclick || null;
  link.hidden = !href;
  if (href) link.href = href;
  else link.removeAttribute('href');
  link.textContent = label || '';
  hide.hidden = !canHide;
  strip.hidden = false;
}

async function draw() {
  const mine = ++drawing;
  const [account, page, { accountStripHidden }] = await Promise.all([
    getAccount(), currentPage(), chrome.storage.local.get({ accountStripHidden: false })]);
  if (mine !== drawing) return;

  if (!account) {
    if (accountStripHidden) { strip.hidden = true; return; }
    return show('Follow this site: a weekly scan of all its pages and its Core Web Vitals over time. Free.', {
      button: 'Connect account',
      onclick: () => chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html#connect') }),
      canHide: true,
    });
  }

  const panel = validPanel(account.panel || '') || DEFAULT_PANEL;
  if (!page) return show(`Connected as ${account.email}.`, { href: panel, label: 'Open the panel' });

  const host = page.hostname.replace(/^www\./, '');
  const site = followedSite(account, page.href);
  if (site) {
    const score = typeof site.score === 'number' ? `Last score ${site.score} of 100.` : 'Its first scan is on the way.';
    return show(`You follow ${host}. ${score}`, { href: `${panel}/#/site/${site.id}`, label: 'Open the report' });
  }
  show(`${host} is not in your sites yet.`, {
    button: 'Follow this site',
    href: panel,
    label: 'Open the panel',
    onclick: async () => {
      if (following) return;
      following = true;
      action.disabled = true;
      try {
        await followSite(page.origin);
        following = false;
        draw();
      } catch (e) {
        following = false;
        if (mine === drawing) show(e.message, { href: panel, label: 'Open the panel' });
        else draw();
      }
    },
  });
}

hide.addEventListener('click', async () => {
  await chrome.storage.local.set({ accountStripHidden: true });
  draw();
});

// The side panel stays open while the tab changes, and the account can be connected or
// disconnected from the options while this is open.
chrome.tabs.onActivated.addListener(draw);
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => { if (changeInfo.url && tab.active) draw(); });
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && ('account' in changes || 'accountStripHidden' in changes)) draw(); });

draw().then(async () => {
  // Sites followed or removed on the panel since the last time show here.
  const account = await getAccount();
  if (account && Date.now() - (account.syncedAt || 0) > FRESH) await refreshAccount().catch(() => {});
}).catch(() => { strip.hidden = true; });
