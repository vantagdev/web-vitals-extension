/*
 Copyright 2020 Google Inc. All Rights Reserved.
 Licensed under the Apache License, Version 2.0 (the "License");
 you may not use this file except in compliance with the License.
 You may obtain a copy of the License at
     http://www.apache.org/licenses/LICENSE-2.0
 Unless required by applicable law or agreed to in writing, software
 distributed under the License is distributed on an "AS IS" BASIS,
 WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 See the License for the specific language governing permissions and
 limitations under the License.
*/

import { sendVitals, getAccount, followedSite, validPanel } from './src/shared/account.js';
import { isPrivateHost } from './src/shared/net.js';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

// Get the optionsNoBadgeAnimation value
// Actual default is false but lets set to true initially in case sync storage
// is slow so users don't experience any animation initially.
let optionsNoBadgeAnimation = true;
chrome.storage.sync.get({
  noBadgeAnimation: false
}, ({noBadgeAnimation}) => {
  optionsNoBadgeAnimation = noBadgeAnimation;
});

// What the popup shows for a tab. Keyed by the tab, with the address the record belongs to,
// so a page can only ever write its own tab's record.
const metricsKey = (tabId) => `metrics:${tabId}`;

// Metrics arrive from a content script, which runs inside a web page: only the five known
// metrics are kept, each as a plausible number and a rating from the fixed list.
const METRIC_NAMES = ['lcp', 'cls', 'inp', 'fcp', 'ttfb'];
const RATINGS = ['good', 'needs-improvement', 'poor'];
function cleanMetrics(metrics) {
  const clean = {};
  METRIC_NAMES.forEach((name) => {
    const metric = metrics && typeof metrics === 'object' ? metrics[name] : null;
    const value = metric && typeof metric.value === 'number' && Number.isFinite(metric.value) && metric.value >= 0 && metric.value < 1e7 ? metric.value : null;
    clean[name] = { value, rating: metric && RATINGS.includes(metric.rating) ? metric.rating : null };
  });
  const start = metrics && typeof metrics.navigationStart === 'number' && Number.isFinite(metrics.navigationStart) ? metrics.navigationStart : null;
  return { ...clean, navigationStart: start, timestamp: new Date().toISOString() };
}

function setExtensionErrorMessage(tab, errorMsg) {
  chrome.storage.local.set({
    [metricsKey(tab.id)]: {
      url: tab.url,
      type: 'error',
      message: errorMsg,
      timestamp: new Date().toISOString()
    }
  })
}

/**
 * Call vitals.js to begin collecting local WebVitals metrics.
 * This will cause the content script to emit an event that kicks off the badging flow.
 * @param {Number} tabId
 */
function getWebVitals(tabId) {
  chrome.scripting.executeScript({
    target: { tabId: tabId },
    files: ['src/browser_action/web-vitals.content.js', 'src/browser_action/on-each-interaction.js', 'src/browser_action/vitals.js'],
  }, () => {
    // Catch errors such as "This page cannot be scripted due
    // to an ExtensionsSettings policy."
    const error = chrome.runtime.lastError;
    if (error && error.message) {
      console.log(error.message);
      chrome.tabs.get(tabId, (tab) => {
        // The tab may be gone by now; reading lastError marks that as handled.
        if (chrome.runtime.lastError || !tab?.url) return;
        setExtensionErrorMessage(tab, error.message);
      });
    }
  });
}

// User has navigated to a new URL in a tab
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const tabIdKey = tabId.toString();

  if (tab.active) {
    chrome.storage.local.set({[tabIdKey]: false});
  } else {
    chrome.storage.local.set({[tabIdKey]: true}); // tab was loaded in background
  }

  if (
    changeInfo.status === 'complete' &&
    tab.url?.startsWith('http') &&
    tab.active
  ) {
    getWebVitals(tabId);
  }
});

// User has made a new or existing tab visible
chrome.tabs.onActivated.addListener(({tabId}) => {
  // Browser pages, the Web Store and local files cannot be scripted: do not try.
  chrome.tabs.get(tabId, (tab) => {
    if (chrome.runtime.lastError || !tab?.url?.startsWith('http')) return;
    getWebVitals(tabId);
  });
});


// Badge and icon updates target a tab that may have closed in the meantime (metrics
// arrive late, animations run on timers). That is expected, not an error to report.
const action = Object.fromEntries(['setIcon', 'setBadgeText', 'setBadgeBackgroundColor'].map(method =>
  [method, (details) => chrome.action[method](details).catch(() => {})]));

/**
 *
 * Update the badge icon based on the overall WebVitals
 * pass rate (i.e good = green icon, poor = red icon)
 * @param {String} badgeCategory - GOOD or POOR
 * @param {Number} tabid
 */
function badgeOverallPerf(badgeCategory, tabid) {
  chrome.tabs.query({
    active: true,
    currentWindow: true,
  }, function(tabs) {
    const currentTab = tabid || tabs[0]?.id;
    if (currentTab === undefined) return;

    switch (badgeCategory) {
      case 'POOR':
        action.setIcon({
          path: '../../icons/slow128w.png',
          tabId: currentTab,
        });
        action.setBadgeText({
          text: '',
          tabId: currentTab,
        });
        break;
      case 'GOOD':
        action.setIcon({
          path: '../../icons/fast128w.png',
          tabId: currentTab,
        });
        // Clear the text a slower page left on this tab's badge.
        action.setBadgeText({
          text: '',
          tabId: currentTab,
        });
        break;
      default:
        action.setIcon({
          path: '../../icons/default128w.png',
          tabId: currentTab,
        });
        action.setBadgeText({
          text: '',
          tabId: currentTab,
        });
        break;
    }
  });
}

/**
 *
 * Badge the icon for a specific metric
 * @param {String} metric
 * @param {Number} value
 * @param {Number} tabid
 */
function badgeMetric(metric, value, rating, tabid) {
  chrome.tabs.query({
    active: true,
    currentWindow: true,
  }, function(tabs) {
    const currentTab = tabid || tabs[0]?.id;
    if (currentTab === undefined) return;
    // A metric that has not been measured yet (INP before any interaction) has no number to show.
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    const bgColor = '#000';

    // If URL is overall failing the thresholds, only show
    // a red badge for metrics actually failing (issues/22)
    if (metric === 'lcp' && rating === 'good') {
      return;
    }
    if (metric === 'cls' && rating === 'good') {
      return;
    }
    if (metric === 'inp' && (rating === 'good' || rating === null)) {
      return;
    }

    switch (metric) {
      case 'lcp':
        action.setIcon({
          path: '../../icons/slow128w-lcp.png',
          tabId: currentTab,
        });
        action.setBadgeBackgroundColor({
          color: bgColor,
          tabId: currentTab,
        });
        action.setBadgeText({
          text: (value / 1000).toFixed(2),
          tabId: currentTab,
        });
        break;
      case 'cls':
        action.setIcon({
          path: '../../icons/slow128w-cls.png',
          tabId: currentTab,
        });
        action.setBadgeBackgroundColor({
          color: bgColor,
          tabId: currentTab,
        });
        action.setBadgeText({
          text: (value).toFixed(2),
          tabId: currentTab,
        });
        break;
      case 'inp':
        action.setIcon({
          path: '../../icons/slow128w-inp.png',
          tabId: currentTab,
        });
        action.setBadgeBackgroundColor({
          color: bgColor,
          tabId: currentTab,
        });
        action.setBadgeText({
          text: value.toFixed(0),
          tabId: currentTab,
        });
        break;
      default:
        action.setIcon({
          path: '../../icons/default128w.png',
          tabId: currentTab,
        });
        action.setBadgeBackgroundColor({
          color: '',
          tabId: currentTab,
        });
        action.setBadgeText({
          text: '',
          tabId: currentTab,
        });
        break;
    }
  });
}

/**
 * Wait ms milliseconds
 *
 * @param {Number} ms
 * @return {Promise}
 */
function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * @param {number} tabId
 * @return {Promise<boolean>}
 */
async function doesTabExist(tabId) {
  try {
    await chrome.tabs.get(tabId);
    return true;
  } catch (_) {
    return false;
  }
}

/** @type {number} */
let globalAnimationId = 0;
/** @type {Map<number, number>} */
const animationsByTabId = new Map();


/**
 * Animate badges between pass/fail -> each failing metric.
 * We track each animation by tabId so that we can handle "cancellation" of the animation on new information.
 * @param {Object} request
 * @param {Number} tabId
 */
async function animateBadges(request, tabId) {
  const animationId = globalAnimationId;
  animationsByTabId.set(tabId, animationId);
  globalAnimationId++;

  const delay = 2000;
  // First badge overall perf
  badgeOverallPerf(request.passesAllThresholds, tabId);

  // If perf is poor, animate the sequence
  if (request.passesAllThresholds === 'POOR') {

    // However, if user has turned this off, then leave it off.
    // Note: if optionsNoBadgeAnimation is flipped, it won't start (or stop)
    // animating immediately until a status change or page reload to avoid
    // having to check continually. This is similar to HUD and console.logs
    // not appearing immediately.
    if (optionsNoBadgeAnimation) {
      return;
    }

    await wait(delay);
    if (animationsByTabId.get(tabId) !== animationId) return;
    badgeMetric('lcp', request.metrics.lcp.value, request.metrics.lcp.rating, tabId);

    await wait(delay);
    if (animationsByTabId.get(tabId) !== animationId) return;
    badgeMetric('inp', request.metrics.inp.value, request.metrics.inp.rating, tabId);

    await wait(delay);
    if (animationsByTabId.get(tabId) !== animationId) return;
    badgeMetric('cls', request.metrics.cls.value, request.metrics.cls.rating, tabId);

    // Loop the animation if no new information came in while we animated.
    await wait(delay);
    if (animationsByTabId.get(tabId) !== animationId) return;
    // Stop animating if the tab is gone
    if (!(await doesTabExist(tabId))) return;
    animateBadges(request, tabId);
  }
}

// message from content script
chrome.runtime.onConnect.addListener((port) => {
  // The last metrics of this page. When the page goes away they are final, and they are sent
  // to the user's account if the extension is connected and the page is on a followed site.
  port.onDisconnect.addListener(() => {
    if (port.sender?.tab?.id !== undefined) flushVitals(port.sender.tab.id);
  });
  port.onMessage.addListener((request) => {
    if (request?.passesAllThresholds !== undefined && port.sender?.tab?.id !== undefined) {
      request = {
        passesAllThresholds: request.passesAllThresholds === 'GOOD' ? 'GOOD' : 'POOR',
        metrics: cleanMetrics(request.metrics),
      };
      rememberVitals(port.sender, request.metrics);
      // e.g passesAllThresholds === 'GOOD' => green badge
      animateBadges(request, port.sender.tab.id);
      // Store latest metrics locally only.
      // The popup will load the metric values from this storage.
      if (port.sender.tab.url) {
        chrome.storage.local.set({
          [metricsKey(port.sender.tab.id)]: { url: port.sender.tab.url, metrics: request.metrics, timestamp: request.metrics.timestamp },
        });
      }
      // send TabId to content script
      port.postMessage({tabId: port.sender.tab.id});
    }
  });
});

// Listen for changes to noBadgeAnimation option
function logStorageChange(changes, area) {
  if (area === 'sync' && 'noBadgeAnimation' in changes) {
    optionsNoBadgeAnimation = changes.noBadgeAnimation.newValue;
  }
}
chrome.storage.onChanged.addListener(logStorageChange);


async function clearOldCacheBackground(tabId) {
  if (!(await doesTabExist(Number(tabId)))) {
    chrome.storage.local.remove([tabId]);
  }
}

async function clearOldCache() {
  const now = Date.now();
  chrome.storage.local.get(null, results => {
    for (let hash in results) {
      if (results[hash].timestamp) {
        // If it's a timestamp, check if still valid
        const timestamp = new Date(results[hash].timestamp).getTime();
        if (now - timestamp > ONE_DAY_MS ) {
          console.log('Removing', hash, results[hash]);
          chrome.storage.local.remove([hash]);
        }
      } else if (typeof results[hash] === 'boolean' && /^\d+$/.test(hash)) {
        // If it's a tab background status, clear that separately
        clearOldCacheBackground(hash);
      }
    }
  });

}

self.addEventListener('activate', _ => {
  clearOldCache();
});

// Response headers, status, server IP and redirect chain of each tab's main document.
// Kept in chrome.storage.session, keyed by tab: the worker is shut down after
// ~30s idle, and anything held in memory would be gone when the popup asks.
const pendingRedirects = new Map(); // requestId -> [{from, to, statusCode}]
const navKey = (tabId) => `nav:${tabId}`;

chrome.webRequest.onBeforeRedirect.addListener(
  (details) => {
    const chain = pendingRedirects.get(details.requestId) || [];
    chain.push({ from: details.url, to: details.redirectUrl, statusCode: details.statusCode });
    pendingRedirects.set(details.requestId, chain);
  },
  { urls: ['<all_urls>'], types: ['main_frame'] }
);

chrome.webRequest.onCompleted.addListener(
  (details) => {
    if (details.tabId < 0) return;

    // A header can repeat (X-Robots-Tag, Set-Cookie): keep every value.
    const headers = {};
    (details.responseHeaders || []).forEach(({ name, value }) => {
      const key = name.toLowerCase();
      if (key === 'set-cookie') return; // never stored
      headers[key] = key in headers ? `${headers[key]}, ${value}` : value;
    });

    const redirectChain = pendingRedirects.get(details.requestId) || [];
    pendingRedirects.delete(details.requestId);

    // A new document makes the popup's saved analysis of this tab obsolete.
    dropAnalysis(details.tabId);

    chrome.storage.session.set({
      [navKey(details.tabId)]: {
        url: details.url,
        statusCode: details.statusCode,
        ip: details.ip || '',
        fromCache: !!details.fromCache,
        headers,
        redirectChain,
        time: Date.now(),
      },
    });
  },
  { urls: ['<all_urls>'], types: ['main_frame'] },
  ['responseHeaders']
);

chrome.webRequest.onErrorOccurred.addListener(
  (details) => pendingRedirects.delete(details.requestId),
  { urls: ['<all_urls>'], types: ['main_frame'] }
);

const ANALYSIS_PARTS = ['server', 'dns', 'seo', 'tech', 'a11y'];
function dropAnalysis(tabId) {
  chrome.storage.session.remove(ANALYSIS_PARTS.map(part => `analysis:${tabId}:${part}`));
}

// ---------- Core Web Vitals for the user's account ----------
//
// The last metrics of each tab are kept in session storage, not in a variable: Chrome stops
// this worker after some seconds of quiet, long before most pages are left. They are sent
// when the page goes away (tab closed, another address loaded, port closed). Only for pages
// of sites the user follows, with the option on, and never from incognito windows.

const vitalsKey = (tabId) => `vitals:${tabId}`;

// What happens to one tab's measurement happens in order: the last metrics of a page and
// the closing of its port arrive together, and must not overtake each other.
const vitalsTurns = new Map();
function inTurn(tabId, work) {
  const turn = (vitalsTurns.get(tabId) || Promise.resolve()).then(work).catch(() => {});
  vitalsTurns.set(tabId, turn);
  turn.then(() => { if (vitalsTurns.get(tabId) === turn) vitalsTurns.delete(tabId); });
  return turn;
}

// Each loaded document is sent once. Its address is the one it was loaded with: in a
// single-page app the metrics belong to that first load, whatever route is showing later.
function rememberVitals(sender, metrics) {
  const tab = sender?.tab;
  if (!tab || tab.incognito || (sender.frameId ?? 0) !== 0) return;
  const url = sender.url || tab.url || '';
  const doc = sender.documentId || url;
  inTurn(tab.id, async () => {
    const key = vitalsKey(tab.id);
    const { [key]: previous } = await chrome.storage.session.get(key);
    if (previous && previous.doc !== doc) {
      // The page before this one went away while this worker was stopped.
      await chrome.storage.session.remove(key);
      sendVitals(previous.url, previous.metrics);
    }
    if (!/^https?:/.test(url)) return;
    const account = await getAccount();
    if (!account || !account.sendVitals || !followedSite(account, url)) return;
    await chrome.storage.session.set({ [key]: { url, metrics, doc } });
  });
}

function flushVitals(tabId) {
  inTurn(tabId, async () => {
    const key = vitalsKey(tabId);
    const { [key]: last } = await chrome.storage.session.get(key);
    if (!last) return;
    await chrome.storage.session.remove(key);
    await sendVitals(last.url, last.metrics);
  });
}

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.local.remove(metricsKey(tabId));
  flushVitals(tabId);
  dropAnalysis(tabId);
  chrome.storage.session.remove(navKey(tabId));
  chrome.storage.local.remove(tabId.toString());
});

chrome.runtime.onStartup.addListener(() => clearOldCache());

// Only the extension's own pages (popup, side panel, options) may ask the worker
// to fetch: a content script runs inside a web page and must not get a
// cross-origin read through it.
function isExtensionPage(sender) {
  // A content script reports the URL of the web page it runs in; our own pages
  // (popup, side panel, options, or the popup opened in a tab) report an extension URL.
  return sender.id === chrome.runtime.id && String(sender.url || '').startsWith(chrome.runtime.getURL(''));
}

function parseHttpUrl(value) {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch (_e) {
    return null;
  }
}

const hostOf = (value) => parseHttpUrl(value)?.hostname || '';

// A website must not be able to make the extension reach into the user's network: an
// address in there is only read when the page being analysed is itself in there.
const mayReach = (url, page) => !isPrivateHost(url.hostname) || isPrivateHost(hostOf(page) || 'public.example');
const BLOCKED = 'Address inside your network: not requested';

// A public name can point at an address inside the network, which only shows once the
// server answers. Chrome reports the address that answered each of the worker's own
// requests; it is kept here just long enough for the check below.
const OWN_ORIGIN = chrome.runtime.getURL('').replace(/\/$/, '');
const answeredBy = new Map(); // url -> ip
chrome.webRequest.onResponseStarted.addListener(
  (details) => {
    if (details.tabId >= 0 || details.initiator !== OWN_ORIGIN || !details.ip) return;
    if (answeredBy.size > 500) answeredBy.clear();
    answeredBy.set(details.url.split('#')[0], details.ip);
  },
  { urls: ['<all_urls>'], types: ['xmlhttprequest', 'image', 'other'] }
);

// True when the answer came from inside the network (by the final address after
// redirects, or by the IP that answered) for a page that is not in there itself.
function fromInside(response, page) {
  const finalUrl = parseHttpUrl(response.url);
  if (!finalUrl) return false;
  const key = finalUrl.href.split('#')[0];
  const ip = answeredBy.get(key);
  answeredBy.delete(key);
  if (!mayReach(finalUrl, page)) return true;
  return !!ip && isPrivateHost(ip) && !isPrivateHost(hostOf(page) || 'public.example');
}

// The checks above read the first address and the answer. In between, a redirect could still
// send a request into the network, so Chrome itself is told to refuse every request of this
// extension to a local address, at each hop. Two exceptions, both narrow: the panel when it
// runs on this computer, and any request made while analysing a page that is itself local.
const dnr = chrome.declarativeNetRequest;
const OWN_REQUESTS = { initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest', 'image', 'media', 'font', 'other'] };
const START = '^https?://([^/?#]*@)?';
const END = '(:\\d+)?([/?#]|$)';
const LOCAL_ADDRESSES = [
  '(localhost|[^/?#:@]*\\.(localhost|local|internal|intranet|lan|home|corp|home\\.arpa))\\.?',
  '[^./?#:@\\[\\]]+\\.?', // a name without a dot: a machine of the local network
  '(0|10|127)\\.\\d+\\.\\d+\\.\\d+',
  '(169\\.254\\.\\d+|192\\.168\\.\\d+|192\\.0\\.0|198\\.1[89]\\.\\d+)\\.\\d+',
  '172\\.(1[6-9]|2\\d|3[01])\\.\\d+\\.\\d+',
  '100\\.(6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\.\\d+\\.\\d+',
  '(22[4-9]|2[3-5]\\d)\\.\\d+\\.\\d+\\.\\d+',
  '\\[(::1?|::ffff:[^\\]]*|::[0-9a-f]{1,4}:[0-9a-f]{1,4}|64:ff9b::(a[0-9a-f]{2}|7f[0-9a-f]{2}|c0a8|a9fe|ac1[0-9a-f]):[^\\]]*|f[cd][0-9a-f]{2}:[^\\]]*|fe[89a-f][0-9a-f]:[^\\]]*)\\]',
].map((host) => START + host + END);
const RULE_LOCAL_PAGE = 50; // while a local page is analysed
const RULE_PANEL = 60; // 60, 61: a panel on this computer

async function localPanelRules() {
  const { panelUrl: custom, account } = await chrome.storage.local.get({ panelUrl: '', account: null });
  const origins = new Set([custom, account?.panel].map((value) => validPanel(value || '')).filter((origin) => origin.startsWith('http:')));
  return [...origins].slice(0, 2).map((origin, index) => ({
    id: RULE_PANEL + index, priority: 2, action: { type: 'allow' }, condition: { ...OWN_REQUESTS, urlFilter: `|${origin}/api/` },
  }));
}

async function guardNetwork() {
  if (!dnr) return;
  const rules = [];
  for (const [index, regexFilter] of LOCAL_ADDRESSES.entries()) {
    const { isSupported, reason } = await dnr.isRegexSupported({ regex: regexFilter });
    if (isSupported) rules.push({ id: index + 1, priority: 1, action: { type: 'block' }, condition: { ...OWN_REQUESTS, regexFilter } });
    else console.warn('Network rule left out:', regexFilter, reason);
  }
  rules.push(...await localPanelRules());
  const old = (await dnr.getSessionRules()).map((rule) => rule.id);
  await dnr.updateSessionRules({ removeRuleIds: old, addRules: rules });
}
let networkGuarded = guardNetwork().catch((e) => console.warn('Network rules not set:', e));

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !dnr || !('panelUrl' in changes || 'account' in changes)) return;
  networkGuarded = networkGuarded.then(async () => {
    await dnr.updateSessionRules({ removeRuleIds: [RULE_PANEL, RULE_PANEL + 1], addRules: await localPanelRules() });
  }).catch((e) => console.warn('Network rules not updated:', e));
});

// fetch() for an address taken from a page. Requests made for a local page may go anywhere,
// for as long as one of them is under way.
let localWork = 0;
let localAllowed = Promise.resolve();
async function reach(url, page, init) {
  await networkGuarded;
  const local = dnr && isPrivateHost(hostOf(page) || 'public.example');
  if (local) {
    if (localWork++ === 0) {
      localAllowed = localAllowed.then(() => dnr.updateSessionRules({
        removeRuleIds: [RULE_LOCAL_PAGE],
        addRules: [{ id: RULE_LOCAL_PAGE, priority: 2, action: { type: 'allow' }, condition: { ...OWN_REQUESTS, urlFilter: '|http' } }],
      })).catch(() => {});
    }
    await localAllowed;
  }
  try {
    return await fetch(url.href, init);
  } finally {
    if (local && --localWork === 0) {
      localAllowed = localAllowed.then(() => (localWork === 0 ? dnr.updateSessionRules({ removeRuleIds: [RULE_LOCAL_PAGE] }) : null)).catch(() => {});
    }
  }
}

// The overlay's stylesheet, for the content script: pages cannot read the extension's files.
let overlayCss = null;
const getOverlayCss = () => overlayCss ||= fetch(chrome.runtime.getURL('src/browser_action/viewer.css'))
  .then((response) => (response.ok ? response.text() : Promise.reject(new Error('No overlay styles'))))
  .catch((e) => { overlayCss = null; throw e; });

const sameDocument = (a, b) => String(a).split('#')[0] === String(b).split('#')[0];

async function getNavigation(request) {
  let entry = null;
  if (typeof request.tabId === 'number') {
    entry = (await chrome.storage.session.get(navKey(request.tabId)))[navKey(request.tabId)] || null;
  } else {
    const all = await chrome.storage.session.get(null);
    entry = Object.entries(all)
      .filter(([key, value]) => key.startsWith('nav:') && sameDocument(value.url, request.url))
      .map(([, value]) => value)
      .sort((x, y) => y.time - x.time)[0] || null;
  }
  // A single-page app changes the URL without a new document: the headers still
  // describe the document the tab loaded, so only the path may differ.
  if (entry && request.url) {
    try {
      if (new URL(entry.url).origin !== new URL(request.url).origin) entry = null;
    } catch (_e) {
      entry = null;
    }
  }
  // After Back/Forward from the page cache, or a navigation that failed, the tab shows a
  // document this entry does not describe. The caller sends the URL the document was
  // loaded from; when it differs, the headers are unknown rather than someone else's.
  if (entry && request.documentUrl && !sameDocument(entry.url, request.documentUrl)) entry = null;
  if (!entry) return { found: false, headers: {}, statusCode: null, redirectChain: [], ip: '' };
  return { found: true, ...entry };
}

async function fetchText(url, accept, maxChars, page, timeout = 8000) {
  if (!mayReach(url, page)) return { ok: false, status: 0, error: BLOCKED };
  const response = await reach(url, page, {
    method: 'GET',
    headers: { 'Accept': accept || '*/*' },
    credentials: 'omit',
    signal: AbortSignal.timeout(timeout),
  });
  // A redirect may have led inside the network: nothing of that answer is passed on.
  if (fromInside(response, page)) {
    response.body?.cancel();
    return { ok: false, status: 0, error: BLOCKED };
  }
  const headers = {};
  response.headers.forEach((value, name) => { headers[name.toLowerCase()] = value; });
  const text = (await response.text()).slice(0, maxChars);
  return {
    ok: response.ok,
    status: response.status,
    finalUrl: response.url,
    redirected: response.redirected,
    contentType: headers['content-type'] || '',
    headers,
    text,
  };
}

// HEAD first; some servers refuse it, so those are retried with GET.
async function checkLink(href, page) {
  const url = parseHttpUrl(href);
  if (!url) return { url: href, status: 0, ok: false, error: 'Not an http(s) link' };
  if (!mayReach(url, page)) return { url: href, status: 0, ok: false, error: BLOCKED };
  const attempt = async (method) => {
    const response = await reach(url, page, {
      method,
      credentials: 'omit',
      redirect: 'follow',
      signal: AbortSignal.timeout(9000),
    });
    if (method === 'GET') response.body?.cancel();
    return response;
  };
  try {
    let response = await attempt('HEAD');
    if ([400, 403, 404, 405, 406, 501].includes(response.status)) response = await attempt('GET');
    if (fromInside(response, page)) return { url: href, status: 0, ok: false, error: BLOCKED };
    return {
      url: href,
      status: response.status,
      ok: response.ok,
      redirected: response.redirected,
      finalUrl: response.url,
    };
  } catch (e) {
    return { url: href, status: 0, ok: false, error: e.name === 'TimeoutError' ? 'Timed out' : 'No response' };
  }
}

// The image a page proposes for social cards, as a data: URL, so that extension pages
// never load anything from an address chosen by a website.
const IMAGE_LIMIT = 3 * 1024 * 1024;
async function fetchImage(url, page) {
  if (!url || url.protocol !== 'https:' || !mayReach(url, page)) return { ok: false, error: 'Request not allowed' };
  const response = await reach(url, page, {
    headers: { 'Accept': 'image/*' },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(8000),
  });
  const inside = fromInside(response, page);
  const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const tooBig = Number(response.headers.get('content-length') || 0) > IMAGE_LIMIT;
  if (!response.ok || !/^image\/[a-z0-9.+-]+$/.test(type) || tooBig || inside) {
    response.body?.cancel();
    return { ok: false, error: 'Not a usable image' };
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > IMAGE_LIMIT) return { ok: false, error: 'Not a usable image' };
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return { ok: true, dataUrl: `data:${type};base64,${btoa(binary)}` };
}

async function checkLinks(urls, page) {
  const queue = urls.slice(0, 80);
  const results = new Array(queue.length);
  let next = 0;
  const worker = async () => {
    while (next < queue.length) {
      const index = next++;
      results[index] = await checkLink(queue[index], page);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return results;
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  const handlers = {
    GET_RESPONSE_HEADERS: () => getNavigation(request),
    // robots.txt, sitemaps, llms.txt and the page's own source.
    FETCH_SEO_RESOURCE: () => {
      const url = parseHttpUrl(request.url);
      if (!url) return { ok: false, status: 0, error: 'Request not allowed' };
      return fetchText(url, request.accept, request.maxChars ? Math.min(request.maxChars, 4000000) : 2000000, request.page);
    },
    CHECK_LINKS: () => checkLinks(Array.isArray(request.urls) ? request.urls : [], request.page),
    FETCH_IMAGE: () => fetchImage(parseHttpUrl(request.url), request.page),
  };

  if (request?.type === 'OVERLAY_CSS') {
    if (sender.id !== chrome.runtime.id) return false;
    getOverlayCss().then((css) => sendResponse({ css }), () => sendResponse({ css: '' }));
    return true;
  }

  const handler = handlers[request?.type];
  if (!handler) return false; // not ours: let other listeners answer

  if (!isExtensionPage(sender)) {
    sendResponse({ ok: false, status: 0, error: 'Request not allowed' });
    return false;
  }

  Promise.resolve()
    .then(handler)
    .then(sendResponse)
    .catch(error => sendResponse({ ok: false, status: 0, error: error.message }));
  return true; // answered asynchronously
});


