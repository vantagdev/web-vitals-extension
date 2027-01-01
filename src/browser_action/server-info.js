/*
 Copyright 2025 vantag.dev. All Rights Reserved.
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

// The IP is the one the browser actually connected to (captured by the service
// worker), with a DNS lookup as fallback. Location comes from a public IP
// database; delivery and security details are read from the response headers.

import { isPrivateHost } from '../shared/net.js';

const GEO_PROVIDERS = [
  {
    name: 'ipwho.is',
    url: (ip) => `https://ipwho.is/${encodeURIComponent(ip)}`,
    parse: (data) => {
      if (data.success === false) throw new Error(data.message || 'lookup refused');
      const connection = data.connection || {};
      return {
        city: data.city, region: data.region, country: data.country, countryCode: data.country_code,
        timezone: data.timezone?.id, isp: connection.isp, org: connection.org,
        asn: connection.asn ? `AS${connection.asn}` : '',
      };
    },
  },
  {
    name: 'ipinfo.io',
    url: (ip) => `https://ipinfo.io/${encodeURIComponent(ip)}/json`,
    parse: (data) => {
      if (data.error || data.bogon) throw new Error('lookup refused');
      // "org" arrives as "AS13335 Cloudflare, Inc."
      const [, asn = '', org = data.org || ''] = String(data.org || '').match(/^(AS\d+)\s+(.*)$/) || [];
      return {
        city: data.city, region: data.region, country: countryName(data.country), countryCode: data.country,
        timezone: data.timezone, isp: org, org, asn,
      };
    },
  },
  {
    name: 'ipapi.is',
    url: (ip) => `https://api.ipapi.is/?q=${encodeURIComponent(ip)}`,
    parse: (data) => {
      if (data.error || !data.ip) throw new Error('lookup refused');
      const location = data.location || data;
      const asn = typeof data.asn === 'object' && data.asn ? data.asn : {};
      const company = typeof data.company === 'object' && data.company ? data.company.name : data.company;
      return {
        city: location.city, region: location.state || location.region, country: location.country,
        countryCode: location.country_code || '', timezone: location.timezone,
        isp: asn.org || company, org: company || asn.org,
        asn: asn.asn ? `AS${asn.asn}` : String(typeof data.asn === 'string' ? data.asn : '').split(' ')[0],
      };
    },
  },
];

function countryName(code) {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) || code;
  } catch (_e) {
    return code || '';
  }
}

async function fetchJson(url, timeout = 6000) {
  const response = await fetch(url, {
    headers: { 'Accept': 'application/json' },
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

// The URL the tab's document was actually loaded from (it survives client-side route
// changes), so the worker can tell whether its captured headers belong to this document.
export async function getDocumentUrl(tabId) {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => performance.getEntriesByType('navigation')[0]?.name || location.href,
    });
    return result || undefined;
  } catch (_e) {
    return undefined; // The page cannot be scripted: the worker skips the comparison.
  }
}

const describe = (e) => (e.name === 'TimeoutError' || e.name === 'AbortError')
  ? 'timed out'
  : (/failed to fetch/i.test(e.message) ? 'request blocked or offline' : e.message);

export class ServerInfo {
  constructor(url) {
    this.hostname = new URL(url).hostname;
    this.url = url;
  }

  async resolveIP() {
    // URL.hostname keeps the brackets of an IPv6 literal.
    const literal = this.hostname.replace(/^\[|\]$/g, '');
    if (/^[\d.]+$/.test(literal) || literal.includes(':')) return literal;

    for (const type of ['A', 'AAAA']) {
      const data = await fetchJson(`https://dns.google/resolve?name=${encodeURIComponent(this.hostname)}&type=${type}`, 4000);
      const wanted = type === 'A' ? 1 : 28;
      const record = (data.Answer || []).find(answer => answer.type === wanted);
      if (record) return record.data;
    }
    throw new Error('no A or AAAA record');
  }

  // Tries each location provider in turn: free services rate-limit, and one being down should not blank the tab.
  async locate(ip) {
    const failures = [];
    for (const provider of GEO_PROVIDERS) {
      try {
        const place = provider.parse(await fetchJson(provider.url(ip)));
        return { ...place, source: provider.name };
      } catch (e) {
        failures.push(`${provider.name}: ${describe(e)}`);
      }
    }
    throw new Error(failures.join('; '));
  }

  async getServerInfo() {
    let navigation = null;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      navigation = await chrome.runtime.sendMessage({
        type: 'GET_RESPONSE_HEADERS', url: this.url, tabId: tab?.id, documentUrl: await getDocumentUrl(tab?.id),
      });
    } catch (_e) {
      // No captured navigation: fall back to DNS below.
    }
    let captured = navigation?.found === true;
    let headersNote = '';
    // The worker did not see this page load (the tab predates the extension, or the page came
    // from the back/forward cache): ask for the page again and say that is what is shown.
    if (!captured && /^https?:/i.test(this.url)) {
      try {
        const fresh = await chrome.runtime.sendMessage({
          type: 'FETCH_SEO_RESOURCE', url: this.url.split('#')[0], accept: 'text/html', maxChars: 1000, page: this.url,
        });
        if (fresh?.status) {
          navigation = { found: true, headers: fresh.headers || {}, statusCode: fresh.status, redirectChain: [], ip: '', fromCache: false };
          captured = true;
          headersNote = 'From a fresh request, not this page load';
        }
      } catch (_e) {
        // Leave the panels empty with the note below.
      }
    }

    let ip = navigation?.ip || '';
    let ipSource = 'connection';
    if (!ip) {
      ipSource = 'dns';
      try {
        ip = await this.resolveIP();
      } catch (e) {
        throw new Error(`Could not resolve ${this.hostname} (${describe(e)})`, { cause: e });
      }
    }

    const info = {
      ip,
      ipSource,
      hostname: this.hostname,
      location: 'Unavailable', country: 'Unavailable', countryCode: '', region: 'Unavailable',
      timezone: 'Unavailable', isp: 'Unavailable', org: 'Unavailable', asn: 'Unavailable',
      geoSource: '',
      note: '',
      delivery: captured ? analyseDelivery(navigation) : null,
      security: captured ? analyseSecurity(navigation.headers, this.url) : null,
      headersNote: captured ? headersNote : 'The response headers of this page could not be read.',
    };

    const isPrivate = isPrivateHost(ip);
    if (isPrivate) {
      info.note = 'This is a private or local address, so it has no public location.';
      return info;
    }

    try {
      const place = await this.locate(ip);
      const text = (value) => value || 'N/A';
      Object.assign(info, {
        location: [place.city, place.region].filter(Boolean).join(', ') || 'N/A',
        country: text(place.country),
        countryCode: place.countryCode || '',
        region: text(place.region),
        timezone: text(place.timezone),
        isp: text(place.isp),
        org: text(place.org),
        asn: text(place.asn),
        geoSource: place.source,
      });
    } catch (e) {
      info.note = `Location lookup failed (${e.message}). If the extension was just updated, reload it in chrome://extensions so its new permissions apply.`;
    }

    return info;
  }

  static async load(url) {
    return new ServerInfo(url).getServerInfo();
  }
}

// ---------- Response headers ----------

function formatSeconds(seconds) {
  if (seconds >= 86400) return `${Math.round(seconds / 86400)} days`;
  if (seconds >= 3600) return `${Math.round(seconds / 3600)} hours`;
  if (seconds >= 60) return `${Math.round(seconds / 60)} minutes`;
  return `${seconds} seconds`;
}

function analyseDelivery(navigation) {
  const headers = navigation.headers || {};
  const cacheControl = headers['cache-control'] || '';
  const cdnCache = headers['cf-cache-status'] || headers['x-cache'] || headers['x-vercel-cache'] || headers['x-nf-cache-status'] || '';
  const maxAge = cacheControl.match(/(?:s-maxage|max-age)=(\d+)/i);

  let cacheSummary = 'No Cache-Control header';
  if (/no-store/i.test(cacheControl)) cacheSummary = 'Not cacheable (no-store)';
  else if (/no-cache|max-age=0/i.test(cacheControl)) cacheSummary = 'Revalidated on every visit';
  else if (maxAge) cacheSummary = `Cacheable for ${formatSeconds(Number(maxAge[1]))}`;
  else if (cacheControl) cacheSummary = cacheControl;

  return {
    status: navigation.statusCode,
    server: headers['server'] || 'Not disclosed',
    poweredBy: headers['x-powered-by'] || '',
    compression: headers['content-encoding'] || 'None',
    compressed: !!headers['content-encoding'],
    contentType: headers['content-type'] || 'N/A',
    cacheSummary,
    cdnCache,
    http3: /h3/.test(headers['alt-svc'] || ''),
    servedFromBrowserCache: !!navigation.fromCache,
    redirects: (navigation.redirectChain || []).length,
  };
}

function analyseSecurity(headers = {}, url) {
  const csp = headers['content-security-policy'] || '';
  const hsts = headers['strict-transport-security'] || '';
  const hstsAge = Number((hsts.match(/max-age=(\d+)/i) || [])[1] || 0);
  const isHttps = url.startsWith('https:');
  const unsafeCsp = /unsafe-inline|unsafe-eval/.test(csp);

  const checks = [
    { label: 'HTTPS', state: isHttps ? 'pass' : 'fail', value: isHttps ? 'Yes' : 'No' },
    {
      label: 'HSTS',
      state: hsts && hstsAge >= 15552000 ? 'pass' : 'warn',
      value: !hsts ? 'Not set' : `max-age ${formatSeconds(hstsAge)}${/includesubdomains/i.test(hsts) ? ', subdomains' : ''}${/preload/i.test(hsts) ? ', preload' : ''}`,
    },
    {
      label: 'CSP',
      state: csp && !unsafeCsp ? 'pass' : 'warn',
      value: !csp ? (headers['content-security-policy-report-only'] ? 'Report-only' : 'Not set')
        : (unsafeCsp ? 'Set, allows unsafe-inline or unsafe-eval' : 'Set'),
    },
    {
      label: 'Clickjacking',
      state: headers['x-frame-options'] || /frame-ancestors/i.test(csp) ? 'pass' : 'warn',
      value: /frame-ancestors/i.test(csp) ? 'frame-ancestors' : (headers['x-frame-options'] || 'Not set'),
    },
    {
      label: 'MIME sniffing',
      state: /nosniff/i.test(headers['x-content-type-options'] || '') ? 'pass' : 'warn',
      value: headers['x-content-type-options'] || 'Not set',
    },
    {
      label: 'Referrer-Policy',
      state: headers['referrer-policy'] ? 'pass' : 'warn',
      value: headers['referrer-policy'] || 'Not set',
    },
    {
      label: 'Permissions-Policy',
      state: headers['permissions-policy'] ? 'pass' : 'info',
      value: headers['permissions-policy'] ? 'Set' : 'Not set',
    },
  ];
  return { checks, passed: checks.filter(check => check.state === 'pass').length };
}
