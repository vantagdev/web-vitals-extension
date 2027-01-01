// The link between the extension and an account on webvitals.vantag.dev.
//
// Nothing here runs unless the user connected the extension from its options. Connected, the
// extension keeps a token in chrome.storage.local (this browser only, never synced) and can:
// list the followed sites, follow a site, and send the Core Web Vitals it measures on pages
// of the followed sites. Pages of any other site are never sent.

// Every build connects to the official panel. A panel on this computer, for development,
// has to be chosen by hand in the options: nothing pairs with localhost on its own.
const OFFICIAL_PANEL = 'https://webvitals.vantag.dev';
export const DEFAULT_PANEL = OFFICIAL_PANEL;
const SITES_MAX_AGE = 6 * 3600 * 1000; // the list of followed sites is read again after six hours

/**
 * The origin of a panel address, or '' when it cannot be used. Only https, or http on this
 * computer for development: the token must never travel in clear.
 */
export function validPanel(value) {
  try {
    const url = new URL(value);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    // The official panel, or one running on this computer. No other address: the pages'
    // content security policy allows nothing else, and a token is never sent elsewhere.
    return url.origin === OFFICIAL_PANEL || (url.protocol === 'http:' && local) ? url.origin : '';
  } catch {
    return '';
  }
}

/** The panel a new connection is made to. Another one can be set in the options, for testing. */
export async function panelUrl() {
  const { panelUrl: custom } = await chrome.storage.local.get({ panelUrl: '' });
  return (custom && validPanel(custom)) || DEFAULT_PANEL;
}

// A connected account only ever talks to the panel that issued its token, whatever the
// options say later: the token is never sent to another address.
const panelOf = (account) => validPanel(account.panel || '') || DEFAULT_PANEL;

/** { token, email, sites: [{ id, url, name, score }], sendVitals, syncedAt } or null. */
export async function getAccount() {
  const { account } = await chrome.storage.local.get({ account: null });
  return account && account.token ? account : null;
}

const saveAccount = (account) => chrome.storage.local.set({ account });

async function call(panel, path, { method = 'GET', body, token } = {}) {
  const request = () => fetch(`${panel}${path}`, {
    method,
    credentials: 'omit', // the token is the only credential: the panel's own cookies are never sent
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  let response;
  try {
    response = await request();
  } catch {
    try {
      // A panel on this computer is reachable only once the worker has allowed its address,
      // which takes a moment after it is typed in the options: one more try.
      if (!panel.startsWith('http://')) throw new Error('unreachable');
      await new Promise((resolve) => setTimeout(resolve, 700));
      response = await request();
    } catch {
      throw new Error('The panel could not be reached. Check your connection and try again.');
    }
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `The panel answered ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

/** Starts connecting: returns { code, secret, url, expiresIn, panel }. The user types the code at "url". */
export async function startPairing(name) {
  const panel = await panelUrl();
  const pairing = await call(panel, '/api/ext/pair', { method: 'POST', body: { name } });
  if (validPanel(pairing.url) !== panel) throw new Error('The panel answered with an address that is not its own. Check the panel address.');
  return { ...pairing, panel };
}

/**
 * Asks whether the user has approved. Returns the account once connected, null while waiting.
 * Throws when the connection expired.
 */
export async function claimPairing(pairing) {
  const data = await call(pairing.panel, '/api/ext/claim', { method: 'POST', body: { secret: pairing.secret } });
  if (data.pending) return null;
  const account = { token: data.token, email: data.email, panel: pairing.panel, sites: [], sendVitals: false, syncedAt: 0 };
  await saveAccount(account);
  return refreshAccount().catch(() => account);
}

/** Reads the account and its sites again. A token that was revoked disconnects the extension. */
export async function refreshAccount() {
  const account = await getAccount();
  if (!account) return null;
  try {
    const data = await call(panelOf(account), '/api/ext/me', { token: account.token });
    // The answer can take seconds: what the user changed meanwhile (the option to send
    // measurements, disconnecting) is kept, so only what the panel said is written.
    const now = await getAccount();
    if (!now || now.token !== account.token) return now;
    const next = { ...now, email: data.email, syncedAt: Date.now(),
      sites: data.sites.map(site => ({ id: site.id, url: site.url, name: site.name, score: site.ok ? site.score : null })) };
    await saveAccount(next);
    return next;
  } catch (e) {
    if (e.status === 401) {
      await chrome.storage.local.remove('account');
      return null;
    }
    throw e;
  }
}

/** Disconnects this browser. The token is removed here even when the panel cannot be reached. */
export async function disconnect() {
  const account = await getAccount();
  if (!account) return;
  await chrome.storage.local.remove('account');
  await call(panelOf(account), '/api/ext/token', { method: 'DELETE', token: account.token }).catch(() => {});
}

export async function setSendVitals(sendVitals) {
  const account = await getAccount();
  if (account) await saveAccount({ ...account, sendVitals });
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/** The followed site a page belongs to, or null. */
export function followedSite(account, pageUrl) {
  const host = hostOf(pageUrl);
  return (host && account?.sites.find(site => hostOf(site.url) === host)) || null;
}

/** Follows a site from the extension. */
export async function followSite(url) {
  const account = await getAccount();
  if (!account) throw new Error('Connect the extension to an account first, in its options.');
  await call(panelOf(account), '/api/ext/sites', { method: 'POST', body: { url }, token: account.token });
  // The site is followed even if reading the list again fails: that is not an error of this action.
  return refreshAccount().catch(() => getAccount());
}

/**
 * Sends the Core Web Vitals of a page, only if the extension is connected, the user left
 * the option on and the page is on a followed site. Never throws: a measurement that
 * cannot be sent is simply lost.
 */
export async function sendVitals(pageUrl, metrics) {
  try {
    let account = await getAccount();
    if (!account || !account.sendVitals || !/^https?:/.test(pageUrl || '')) return;
    if (Date.now() - (account.syncedAt || 0) > SITES_MAX_AGE) account = (await refreshAccount().catch(() => account)) || null;
    if (!account || !followedSite(account, pageUrl)) return;
    const value = (name) => (typeof metrics?.[name]?.value === 'number' ? metrics[name].value : null);
    // Only the origin and the path leave the browser: query strings and fragments can carry
    // personal data (search terms, tokens in links) and the panel does not need them.
    const page = new URL(pageUrl);
    const body = { url: page.origin + page.pathname, lcp: value('lcp'), cls: value('cls'), inp: value('inp'), fcp: value('fcp'), ttfb: value('ttfb') };
    if (body.lcp === null) return; // the page was left before its main content showed
    await call(panelOf(account), '/api/ext/vitals', { method: 'POST', body, token: account.token });
  } catch {
    // Nothing to do: the next visit sends its own.
  }
}
