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

import { loadLocalMetrics, getOptions, getURL } from './chrome.js';
import { CrUX } from './crux.js';
import { LCP, CLS, INP, FCP, TTFB } from './metric.js';
import { ServerInfo } from './server-info.js';
import { DNSInfo } from './dns-info.js';
import { SEOInfo } from './seo-info.js';
import { TechInfo } from './tech-info.js';
import { A11yInfo } from './a11y-info.js';
import { initScheme, toggleScheme } from '../shared/theme.js';

// Small DOM helpers: build nodes with textContent so page data is never parsed as HTML.
function createElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function fillList(list, items) {
  list.replaceChildren(...items.map(text => createElement('li', '', text)));
}

// Loading state for a lazily loaded tab: the status row plus skeleton bars.
function setBusy(tab, busy) {
  const loading = document.getElementById(`${tab}-loading`);
  if (loading) loading.hidden = !busy;

  const stack = document.querySelector(`#${tab}-tab .panel-stack`);
  if (!stack) return;
  if (busy) {
    stack.setAttribute('aria-busy', 'true');
  } else {
    stack.removeAttribute('aria-busy');
  }
}

// Renders a list as chips; the hidden commas keep innerText (export) and screen readers readable.
function fillChips(element, list) {
  if (!list || list.length === 0) {
    element.textContent = 'None detected';
    return;
  }
  const nodes = [];
  list.forEach((item, i) => {
    if (i > 0) nodes.push(createElement('span', 'visually-hidden', ', '));
    nodes.push(createElement('span', 'chip', item));
  });
  element.replaceChildren(...nodes);
}

// Fills a checklist: [{ label, value, state, meta, wide }], state being pass, warn, fail or info.
function renderChecks(container, rows) {
  container.replaceChildren(...rows.map(row => {
    const item = createElement('div', `check${row.wide ? ' check-wide' : ''}`);
    item.dataset.state = row.state || 'info';
    const value = createElement('dd', 'info-value', row.value);
    if (row.meta) value.append(' ', createElement('span', 'check-meta', row.meta));
    value.title = row.meta ? `${row.value} ${row.meta}` : String(row.value ?? '');
    item.append(createElement('dt', '', row.label), value);
    return item;
  }));
}

function formatBytes(bytes) {
  if (!bytes) return '';
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// Width of a string as a search result would set it, to tell truncation by pixels rather than characters.
function textWidth(text, font) {
  const context = textWidth.canvas ||= document.createElement('canvas').getContext('2d');
  context.font = font;
  return Math.round(context.measureText(text).width);
}

class Popup {

  static ACTIVE_TAB_STORAGE_KEY = 'webVitalsActiveTab';
  static SEO_SUBTAB_STORAGE_KEY = 'webVitalsSeoSubtab';

  constructor({ metrics, background, options, url, error }) {
    const { timestamp, ..._metrics } = metrics || {};
    // Format as a short timestamp (HH:MM:SS).
    const formattedTimestamp = timestamp ?
      new Date(timestamp).toLocaleTimeString('en-US', { hourCycle: 'h23' }) : '';

    this.timestamp = formattedTimestamp;
    this._metrics = _metrics;
    this.background = background;
    this.options = options || {};
    this.metrics = {};
    this.url = url || '';
    // The running or finished load of each tab, so the export can wait for it.
    this.pending = {};

    this.init();

    if (error) {
      this.setStatus('Web Vitals are unavailable for this page.\n' + error);
    }
  }

  init() {
    this.initTheme();
    this.initViewMode();
    this.initLiveUpdates();
    this.initSidePanel();
    this.initTabs();
    this.initStatus();
    this.initPage();
    this.initTimestamp();
    this.initMetrics();
    this.initFieldData();
    this.initExportButton();
    this.initFooterLinks();
  }

  initTheme() {
    // Follows the system scheme unless the user pinned one (shared with the options page).
    initScheme();
    document.getElementById('theme-toggle')?.addEventListener('click', () => toggleScheme());
  }

  // theme-init.js already reads ?view= from the URL. This covers a window opened
  // without it (a stale side panel path, or the page in a tab): anything that is
  // not the toolbar popup lays out fluid.
  initViewMode() {
    const root = document.documentElement;
    if (root.classList.contains('is-panel') || root.classList.contains('is-popup')) return;

    let isPopup = window.innerWidth >= 500;
    try {
      const popups = chrome.extension?.getViews?.({ type: 'popup' });
      if (popups) isPopup = popups.includes(window);
    } catch (_e) {
      // Keep the width-based answer.
    }
    root.classList.add(isPopup ? 'is-popup' : 'is-panel');
  }

  initSidePanel() {
    const sidePanelButton = document.getElementById('sidePanel');
    if (!sidePanelButton) {
      return;
    }

    if (!chrome.sidePanel || !chrome.sidePanel.open) {
      sidePanelButton.disabled = true;
      sidePanelButton.title = 'The side panel needs Chrome 114 or later';
      return;
    }

    sidePanelButton.addEventListener('click', async () => {
      try {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const windowId = activeTab?.windowId;

        if (!windowId) {
          throw new Error('No se encontro una ventana activa');
        }

        await chrome.sidePanel.open({ windowId });

        // Close popup after opening the side panel to avoid overlaying both UIs.
        window.close();
      } catch (error) {
        console.error('No se pudo abrir el Side Panel:', error);
      }
    });
  }

  // The side panel stays open while the user browses, so it follows the tab shown in its
  // own window. The popup closes on any tab change and needs none of this.
  initLiveUpdates() {
    if (!document.documentElement.classList.contains('is-panel')) return;
    if (!chrome.tabs?.onActivated || !chrome.tabs?.onUpdated) return;

    let ownWindowId = null;
    chrome.windows?.getCurrent?.().then(current => { ownWindowId = current.id; }).catch(() => {});
    const inOwnWindow = (windowId) => ownWindowId === null || windowId === ownWindowId;

    let refreshTimeout = null;
    const scheduleRefresh = () => {
      clearTimeout(refreshTimeout);
      refreshTimeout = setTimeout(() => window.location.reload(), 250);
    };

    chrome.tabs.onActivated.addListener(({ windowId }) => {
      if (inOwnWindow(windowId)) scheduleRefresh();
    });

    chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
      if (!tab?.active || !inOwnWindow(tab.windowId)) return;
      if (changeInfo.status === 'complete' || changeInfo.url) scheduleRefresh();
    });
  }

  initTabs() {
    const tabButtons = document.querySelectorAll('.tab-button');
    const tabContents = document.querySelectorAll('.tab-content');

    tabButtons.forEach(button => {
      button.addEventListener('click', () => {
        const targetTab = button.getAttribute('data-tab');

        this.activateTab(targetTab, tabButtons, tabContents);
      });
    });

    // Arrow keys move focus along the tab strip; Enter or Space selects
    // (selection by activation, because each tab fetches its data on demand).
    this.initTabKeys(document.querySelector('.tab-navigation'));

    // localStorage, not sessionStorage: the popup is a new session every time it
    // opens, and it should come back on the tab the user left.
    let savedTab = 'vitals';
    try {
      savedTab = localStorage.getItem(Popup.ACTIVE_TAB_STORAGE_KEY) || 'vitals';
    } catch (_e) {
      // Keep the default tab when storage is unavailable.
    }

    this.activateTab(savedTab, tabButtons, tabContents);
    this.initSubtabs();
    this.initSeoTools();
  }

  // Roving tabindex for a tablist: arrows, Home and End move focus between its tabs.
  initTabKeys(tabList) {
    tabList?.addEventListener('keydown', (event) => {
      const tabs = Array.from(tabList.querySelectorAll('[role="tab"]'));
      const current = tabs.indexOf(document.activeElement);
      if (current === -1) return;

      let next = null;
      if (event.key === 'ArrowRight') next = (current + 1) % tabs.length;
      if (event.key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = tabs.length - 1;
      if (next === null) return;

      event.preventDefault();
      tabs.forEach((tab, i) => { tab.tabIndex = i === next ? 0 : -1; });
      tabs[next].focus();
      tabs[next].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }

  // The SEO tab is split into sections; the one in view is remembered like the main tab.
  initSubtabs() {
    const tabList = document.querySelector('.subtabs');
    if (!tabList) return;
    const buttons = Array.from(tabList.querySelectorAll('.subtab'));

    const activate = (name) => {
      const target = buttons.find(button => button.dataset.subtab === name) || buttons[0];
      buttons.forEach(button => {
        const selected = button === target;
        button.setAttribute('aria-selected', String(selected));
        button.tabIndex = selected ? 0 : -1;
        document.getElementById(`seo-sub-${button.dataset.subtab}`).hidden = !selected;
      });
      try {
        localStorage.setItem(Popup.SEO_SUBTAB_STORAGE_KEY, target.dataset.subtab);
      } catch (_e) {
        // Ignore persistence failures.
      }
    };

    buttons.forEach(button => button.addEventListener('click', () => activate(button.dataset.subtab)));
    this.initTabKeys(tabList);

    let saved = 'overview';
    try {
      saved = localStorage.getItem(Popup.SEO_SUBTAB_STORAGE_KEY) || 'overview';
    } catch (_e) {
      // Keep the default section.
    }
    activate(saved);
  }

  activateTab(targetTab, tabButtons, tabContents) {
    if (!targetTab) {
      return;
    }

    const targetButton = document.querySelector(`.tab-button[data-tab="${targetTab}"]`);
    const targetContent = document.getElementById(`${targetTab}-tab`);

    if (!targetButton || !targetContent) {
      return;
    }

    // Remove active class from all buttons and contents.
    tabButtons.forEach(btn => {
      const selected = btn === targetButton;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-selected', String(selected));
      btn.tabIndex = selected ? 0 : -1;
    });
    tabContents.forEach(content => {
      const selected = content === targetContent;
      content.classList.toggle('active', selected);
      content.hidden = !selected;
    });

    // Persist user selection across reloads.
    try {
      localStorage.setItem(Popup.ACTIVE_TAB_STORAGE_KEY, targetTab);
    } catch (_e) {
      // Ignore persistence failures.
    }

    // Load server info if server tab is clicked.
    if (targetTab === 'server' && !this.serverInfoLoaded) {
      this.pending.server = this.loadServerInfo();
    }

    // Load DNS info if DNS tab is clicked.
    if (targetTab === 'dns' && !this.dnsInfoLoaded) {
      this.pending.dns = this.loadDNSInfo();
    }

    // Load SEO info if SEO tab is clicked.
    if (targetTab === 'seo' && !this.seoInfoLoaded) {
      this.pending.seo = this.loadSEOInfo();
    }

    // Load Tech info if Tech tab is clicked.
    if (targetTab === 'tech' && !this.techInfoLoaded) {
      this.pending.tech = this.loadTechInfo();
    }

    // Load A11y info if A11y tab is clicked.
    if (targetTab === 'a11y' && !this.a11yInfoLoaded) {
      this.pending.a11y = this.loadA11yInfo();
    }
  }

  async loadServerInfo() {
    setBusy('server', true);
    this.serverInfoLoaded = true;
    const note = document.getElementById('server-note');

    try {
      const serverInfo = await this.cached('server', () => ServerInfo.load(this.url), info => !info.note);
      this.serverInfo = serverInfo;

      document.getElementById('server-ip').innerText = serverInfo.ip;
      document.getElementById('server-hostname').innerText = serverInfo.hostname;
      document.getElementById('server-location').innerText = serverInfo.location;
      document.getElementById('server-country').innerText = serverInfo.countryCode
        ? `${serverInfo.country} (${serverInfo.countryCode})`
        : serverInfo.country;
      document.getElementById('server-region').innerText = serverInfo.region;
      document.getElementById('server-timezone').innerText = serverInfo.timezone;
      document.getElementById('server-isp').innerText = serverInfo.isp;
      document.getElementById('server-org').innerText = serverInfo.org;
      document.getElementById('server-asn').innerText = serverInfo.asn;
      document.getElementById('server-meta').innerText = [
        serverInfo.ipSource === 'connection' ? 'IP of this connection' : 'IP from DNS',
        serverInfo.geoSource && `location by ${serverInfo.geoSource}`,
      ].filter(Boolean).join(', ');

      note.innerText = serverInfo.note || '';
      note.hidden = !serverInfo.note;

      // Delivery and security come from the response headers of this page load.
      const delivery = serverInfo.delivery;
      document.getElementById('server-delivery-meta').innerText = serverInfo.headersNote;
      renderChecks(document.getElementById('server-delivery'), delivery ? [
        { label: 'HTTP status', value: delivery.status, state: delivery.status < 300 ? 'pass' : delivery.status < 400 ? 'warn' : 'fail' },
        { label: 'Server', value: delivery.server, meta: delivery.poweredBy },
        { label: 'Compression', value: delivery.compression, state: delivery.compressed ? 'pass' : 'warn' },
        { label: 'HTTP/3', value: delivery.http3 ? 'Offered' : 'Not offered', state: delivery.http3 ? 'pass' : 'info' },
        { label: 'Caching', value: delivery.cacheSummary, wide: true },
        { label: 'CDN cache', value: delivery.cdnCache || 'No CDN cache header' },
        { label: 'Content type', value: delivery.contentType },
      ] : []);

      const security = serverInfo.security;
      document.getElementById('server-security-meta').innerText = security
        ? `${security.passed} of ${security.checks.length} in place`
        : '';
      renderChecks(document.getElementById('server-security'), security ? security.checks : []);
      document.getElementById('server-delivery').closest('.panel').hidden = !delivery && !serverInfo.headersNote;
      document.getElementById('server-security').closest('.panel').hidden = !security;

    } catch (e) {
      const errorMessage = e.message || 'Unable to load server information';
      console.error('Server info error:', errorMessage);

      // One message that says what failed, instead of an error in every cell.
      note.innerText = `${errorMessage}. Switch tabs and come back to try again.`;
      note.hidden = false;
      this.serverInfoLoaded = false;
    } finally {
      setBusy('server', false);
    }
  }

  async loadDNSInfo() {
    setBusy('dns', true);
    this.dnsInfoLoaded = true;

    try {
      const dnsInfo = await this.cached('dns', () => DNSInfo.load(this.url), info => !(info.failedRecordTypes || []).length);

      // Update DNS info fields
      document.getElementById('dns-domain').innerText = dnsInfo.domain;
      document.getElementById('dns-a-record').innerText = dnsInfo.aRecord;
      document.getElementById('dns-aaaa-record').innerText = dnsInfo.aaaaRecord;
      document.getElementById('dns-cname').innerText = dnsInfo.cname;
      document.getElementById('dns-mx').innerText = dnsInfo.mx;
      document.getElementById('dns-ns').innerText = dnsInfo.ns;
      document.getElementById('dns-txt').innerText = dnsInfo.txt;
      document.getElementById('dns-soa').innerText = dnsInfo.soa;

      // MX, NS, TXT and SOA belong to the registrable domain, which a subdomain page does not show by itself.
      document.getElementById('dns-meta').innerText = dnsInfo.rootDomain && dnsInfo.rootDomain !== dnsInfo.domain
        ? `MX, NS, TXT and SOA are those of ${dnsInfo.rootDomain}`
        : '';
      const failed = dnsInfo.failedRecordTypes || [];
      const dnsNote = document.getElementById('dns-note');
      dnsNote.innerText = failed.length ? `These lookups failed and are not the same as "no record": ${failed.join(', ')}.` : '';
      dnsNote.hidden = failed.length === 0;

      // Render discovered subdomains
      const subdomainsContainer = document.getElementById('dns-subdomains-container');
      const subdomainsGrid = document.getElementById('dns-subdomains-grid');
      if (dnsInfo.subdomains && dnsInfo.subdomains.length > 0) {
        subdomainsGrid.replaceChildren(...dnsInfo.subdomains.map(sub => {
          const item = createElement('div', 'info-item');
          item.append(
            createElement('dt', 'info-label', sub.subdomain),
            createElement('dd', 'info-value mono', `${sub.type}: ${sub.value}`)
          );
          return item;
        }));
        subdomainsContainer.hidden = false;
      } else {
        subdomainsContainer.hidden = true;
      }

    } catch (e) {
      const errorMessage = e.message || 'Unable to load DNS information';
      console.error('DNS info error:', errorMessage);

      const dnsNote = document.getElementById('dns-note');
      dnsNote.innerText = `${errorMessage}. Switch tabs and come back to try again.`;
      dnsNote.hidden = false;
      this.dnsInfoLoaded = false;

      const subdomainsContainer = document.getElementById('dns-subdomains-container');
      if (subdomainsContainer) subdomainsContainer.hidden = true;
    } finally {
      setBusy('dns', false);
    }
  }

  async loadSEOInfo() {
    setBusy('seo', true);
    this.seoInfoLoaded = true;
    const errorNote = document.getElementById('seo-error');
    errorNote.hidden = true;

    try {
      const seo = await this.cached('seo', () => SEOInfo.load(this.url, this._metrics));
      this.seoInfo = seo;
      const setText = (id, value) => { document.getElementById(id).innerText = value; };

      // ---- Overview ----
      this.updateSEOScore(seo.seoScore);
      const badge = document.getElementById('seo-indexability-status');
      badge.innerText = seo.indexability.status;
      badge.className = `indexability-badge ${seo.indexability.indexable ? 'indexable' : 'blocked'}`;
      const fails = seo.issues.filter(issue => issue.level === 'fail').length;
      setText('seo-verdict', seo.issues.length === 0
        ? 'No issues found'
        : `${seo.issues.length} ${seo.issues.length === 1 ? 'thing' : 'things'} to fix${fails ? `, ${fails} of them serious` : ''}`);

      setText('seo-word-count', seo.wordCount.toLocaleString());
      setText('seo-h1-count', seo.h1Count);
      document.getElementById('seo-h1-count').style.color = seo.h1Count === 1 ? '' : 'var(--color-needs-improvement-text)';
      setText('seo-h2-count', seo.h2Count);
      setText('seo-sum-images', seo.images.total);
      setText('seo-sum-internal', seo.links.internal);
      setText('seo-sum-external', seo.links.external);

      document.getElementById('seo-issues-list').replaceChildren(...seo.issues.map(issue => {
        const item = createElement('li', `issue issue-${issue.level}`);
        item.append(createElement('span', 'issue-title', issue.title), createElement('span', 'issue-fix', issue.fix));
        return item;
      }));
      document.getElementById('seo-todo').hidden = seo.issues.length === 0;
      setText('seo-issue-count', seo.issues.length);

      // Search preview: breadcrumb, then title and description with their limits in characters and pixels.
      let serpUrl = this.url;
      try {
        const parsed = new URL(this.url);
        const crumbs = parsed.pathname.split('/').filter(Boolean).map(part => decodeURIComponent(part));
        serpUrl = [parsed.hostname, ...crumbs].join(' \u203A ');
      } catch (_e) {
        // Keep the raw URL.
      }
      setText('seo-serp-url', serpUrl);
      setText('seo-title', seo.title || 'No title');
      setText('seo-description', seo.description || 'No meta description: the search engine will pick text from the page.');
      // Google sets desktop titles in 20px Arial within about 580px, and two lines of 14px description (about 920px).
      const titlePx = textWidth(seo.title, '20px Arial');
      const descriptionPx = textWidth(seo.description, '14px Arial');
      document.getElementById('seo-title-meter').value = seo.titleLength;
      document.getElementById('seo-description-meter').value = seo.descriptionLength;
      setText('seo-title-length', `${seo.titleLength} characters, ${titlePx} of 580 px`);
      setText('seo-description-length', `${seo.descriptionLength} characters, ${descriptionPx} of 920 px`);
      const lengthState = (length, min, max, pixels, limit) =>
        length === 0 ? 'poor' : (length >= min && length <= max && pixels <= limit ? 'good' : 'needs-improvement');
      document.getElementById('seo-title-length').style.color =
        `var(--color-${lengthState(seo.titleLength, 30, 60, titlePx, 580)}-text)`;
      document.getElementById('seo-description-length').style.color =
        `var(--color-${lengthState(seo.descriptionLength, 120, 160, descriptionPx, 920)}-text)`;

      // ---- Indexing ----
      const status = Number(seo.httpStatus);
      const canonicalState = { self: 'pass', parameters: 'pass', other: 'warn', missing: 'warn', conflict: 'fail', invalid: 'fail' }[seo.canonical.status];
      const sitemap = seo.sitemap;
      renderChecks(document.getElementById('seo-checks'), [
        { label: 'HTTP status', value: seo.httpStatus || 'Unknown', state: !status ? 'info' : status < 300 ? 'pass' : status < 400 ? 'warn' : 'fail',
          meta: seo.headerSource === 'refetch' ? 'from a fresh request' : '' },
        { label: 'Meta robots', value: seo.robotsMeta || 'Not set', state: seo.metaRobotsBlocks ? 'fail' : 'pass' },
        { label: 'X-Robots-Tag', value: seo.xRobotsTag || (seo.headerSource === 'none' ? 'Unknown' : 'Not set'),
          state: seo.xRobotsBlocks ? 'fail' : (seo.headerSource === 'none' ? 'info' : 'pass') },
        { label: 'robots.txt', value: seo.robots.status, state: seo.robots.valid ? (seo.robots.googlebotBlocked ? 'fail' : 'pass') : (seo.robots.status === 'Not found' ? 'info' : 'warn'),
          meta: seo.robots.googlebotBlocked ? 'blocks Googlebot here' : '' },
        { label: 'Canonical', value: seo.canonical.href || 'Not set', state: canonicalState, meta: seo.canonical.note, wide: true },
        { label: 'Sitemap', value: sitemap.unknown ? 'Could not be read' : sitemap.found ? (sitemap.isIndex ? `Index of ${sitemap.sitemapCount} ${sitemap.sitemapCount === 1 ? 'sitemap' : 'sitemaps'}` : `${sitemap.urlCount.toLocaleString()} URLs`) : 'Not found',
          state: sitemap.found ? 'pass' : 'warn', meta: sitemap.found && !sitemap.declaredInRobots ? 'not declared in robots.txt' : sitemap.note },
        { label: 'In sitemap', value: sitemap.inSitemap === true ? 'Yes' : sitemap.inSitemap === false ? 'No' : (sitemap.found ? 'Not found in the part scanned' : (sitemap.unknown ? 'Unknown' : 'No sitemap')),
          state: sitemap.inSitemap === true ? 'pass' : sitemap.inSitemap === false ? 'warn' : 'info',
          meta: sitemap.lastmod ? `last modified ${sitemap.lastmod.slice(0, 10)}` : '' },
        { label: 'Language', value: seo.language || 'Not set', state: seo.language ? 'pass' : 'warn' },
        { label: 'Viewport', value: seo.viewport || 'Not set', state: seo.viewport ? 'pass' : 'fail' },
        { label: 'Charset', value: seo.charset || 'Not set', state: seo.charset ? 'pass' : 'warn' },
        { label: 'Favicon', value: seo.hasFavicon ? 'Present' : 'Not declared', state: seo.hasFavicon ? 'pass' : 'warn' },
      ]);
      setText('seo-checks-meta', seo.indexability.blockers.length
        ? seo.indexability.blockers.join(', ')
        : seo.indexability.caveats.join(', '));

      renderChecks(document.getElementById('seo-crawlers'), [
        ...seo.robots.crawlers.map(crawler => ({
          label: crawler.label,
          value: crawler.allowed === null ? 'Unknown' : (crawler.allowed ? 'Allowed' : 'Blocked'),
          state: crawler.allowed === null ? 'info' : (crawler.allowed ? 'pass' : (crawler.kind === 'Search' ? 'fail' : 'warn')),
          meta: [crawler.kind, crawler.rule && `${crawler.rule} (group ${crawler.group})`].filter(Boolean).join(', '),
          wide: true,
        })),
        { label: 'llms.txt', value: seo.llms.found ? 'Present' : 'Not found', state: seo.llms.found ? 'pass' : 'info', meta: 'optional guide for AI assistants', wide: true },
      ]);
      setText('seo-crawlers-meta', 'What robots.txt says for this URL');
      const robotsNote = document.getElementById('seo-robots-note');
      robotsNote.innerText = seo.robots.note;
      robotsNote.hidden = !seo.robots.note;

      // Source against the rendered page: what a crawler that does not run JavaScript would miss.
      const rendering = seo.rendering;
      const renderingNote = document.getElementById('seo-rendering-note');
      document.getElementById('seo-rendering-table').hidden = !rendering.available;
      if (rendering.available) {
        document.getElementById('seo-rendering').replaceChildren(...rendering.rows.map(row => {
          const line = createElement('tr', row.same ? '' : 'differs');
          const heading = createElement('th', '', row.label);
          heading.scope = 'row';
          line.append(heading, createElement('td', '', row.raw || 'None'));
          // Identical values are shown once across both columns, so the differences stand out.
          if (row.raw === row.rendered) line.lastChild.colSpan = 2;
          else line.append(createElement('td', '', row.rendered || 'None'));
          return line;
        }));
        setText('seo-rendering-meta', rendering.dependsOnJs
          ? 'JavaScript changes what a crawler sees'
          : `${Math.round(rendering.wordShare * 100)}% of the text is in the HTML source`);
        renderingNote.innerText = rendering.critical.length
          ? `${rendering.critical.join(', ')} ${rendering.critical.length === 1 ? 'differs' : 'differ'} between the source and the rendered page. Crawlers that do not run JavaScript, including most AI crawlers, read the source.`
          : (rendering.dependsOnJs ? 'Less than half of the visible text is in the HTML source: the content depends on JavaScript.' : '');
      } else {
        setText('seo-rendering-meta', '');
        renderingNote.innerText = rendering.note;
      }
      renderingNote.hidden = !renderingNote.innerText;

      // hreflang
      const hreflangSection = document.getElementById('seo-hreflang-section');
      const hreflang = seo.hreflang;
      hreflangSection.hidden = hreflang.entries.length === 0;
      if (hreflang.entries.length > 0) {
        setText('seo-hreflang-count', `${hreflang.entries.length} ${hreflang.entries.length === 1 ? 'alternate' : 'alternates'}`);
        document.getElementById('seo-hreflang-grid').replaceChildren(...hreflang.entries.map(entry => {
          const item = createElement('li', `hreflang-tag${entry.problems.length ? ' has-problem' : ''}`);
          const note = entry.problems.length ? entry.problems.join(', ')
            : (entry.isSelf ? 'This page' : (entry.returnLink ? 'Links back' : ''));
          item.append(
            createElement('span', 'hreflang-code', entry.hreflang),
            createElement('span', 'hreflang-url', entry.href),
            createElement('span', 'hreflang-note', note)
          );
          return item;
        }));
        const warnings = [
          !hreflang.hasSelf && 'This page is not listed among its own alternates.',
          !hreflang.hasXDefault && hreflang.entries.length > 1 && 'There is no x-default alternate.',
        ].filter(Boolean);
        const hreflangWarning = document.getElementById('seo-hreflang-warning');
        hreflangWarning.innerText = warnings.join(' ');
        hreflangWarning.hidden = warnings.length === 0;
      }

      // Redirect chain
      const redirectSection = document.getElementById('seo-redirect-section');
      redirectSection.hidden = seo.redirectChain.length === 0;
      if (seo.redirectChain.length > 0) {
        setText('seo-redirect-count', `${seo.redirectChain.length} ${seo.redirectChain.length === 1 ? 'hop' : 'hops'}`);
        document.getElementById('seo-redirect-chain').replaceChildren(...seo.redirectChain.map(step => {
          const item = createElement('li', 'redirect-step');
          const urls = createElement('span', 'redirect-urls');
          urls.append(
            createElement('span', 'redirect-url', step.from),
            createElement('span', 'redirect-arrow', ' to '),
            createElement('span', 'redirect-url', step.to)
          );
          item.append(createElement('span', 'status-code redirect', String(step.statusCode)), urls);
          return item;
        }));
      }

      // ---- Headings ----
      const headingSection = document.getElementById('seo-heading-section');
      headingSection.hidden = seo.headingOutline.length === 0;
      setText('seo-heading-count', `${seo.headingOutline.length} headings`);
      let lastLevel = 0;
      document.getElementById('seo-heading-outline').replaceChildren(...seo.headingOutline.map(heading => {
        // A level that jumps more than one step below the previous heading is a skip.
        const skipped = lastLevel > 0 && heading.level > lastLevel + 1;
        lastLevel = heading.level;
        const item = createElement('li', `heading-item${skipped ? ' skipped' : ''}`);
        item.style.setProperty('--level', heading.level);
        item.append(createElement('span', 'heading-level', `H${heading.level}`), createElement('span', 'heading-text', heading.text || '(empty)'));
        return item;
      }));
      document.getElementById('seo-heading-warning').hidden = !seo.hasSkippedLevels;

      // ---- Links ----
      setText('seo-links-internal', seo.links.internal);
      setText('seo-links-external', seo.links.external);
      setText('seo-links-unique', seo.links.unique);
      setText('seo-links-nofollow', seo.links.nofollow);
      setText('seo-links-empty', seo.links.emptyAnchor);
      this.renderLinks();

      // ---- Images ----
      const images = seo.images;
      setText('seo-images-count', images.total);
      setText('seo-images-no-alt', images.missingAlt);
      setText('seo-images-no-size', images.noDimensions);
      setText('seo-images-oversized', images.oversized);
      setText('seo-images-heavy', images.heavy);
      setText('seo-images-weight', images.totalBytes ? `${formatBytes(images.totalBytes)} of images loaded` : '');
      const imageRows = images.list.slice(0, 60).map(image => {
        const item = createElement('li', `row${image.problems.length ? ' has-problem' : ''}`);
        const name = image.src.split(/[?#]/)[0].split('/').pop() || image.src;
        const facts = [
          image.naturalWidth ? `${image.naturalWidth} \u00D7 ${image.naturalHeight}` : '',
          image.format.toUpperCase(),
          formatBytes(image.bytes),
          image.lazy ? 'lazy' : '',
        ].filter(Boolean).join(', ');
        const main = createElement('span', 'row-main');
        main.append(createElement('span', 'row-title', name), createElement('span', 'row-sub', image.hasAlt ? (image.alt ? `alt: ${image.alt}` : 'alt is empty (decorative)') : 'no alt attribute'));
        const side = createElement('span', 'row-side');
        side.append(createElement('span', 'row-facts num', facts));
        if (image.problems.length) side.append(createElement('span', 'row-problem', image.problems.join('. ')));
        item.append(main, side);
        item.title = image.src;
        return item;
      });
      document.getElementById('seo-images-list').replaceChildren(...imageRows);
      if (images.total === 0) document.getElementById('seo-images-list').append(createElement('li', 'row row-empty', 'This page has no images.'));
      else if (images.total > imageRows.length) {
        document.getElementById('seo-images-list').append(createElement('li', 'row row-empty', `Showing the ${imageRows.length} images most worth a look, of ${images.total}.`));
      }

      // ---- Structured data ----
      const schema = seo.schema;
      document.getElementById('seo-schema-section').hidden = !schema.hasAny && schema.parseErrors === 0;
      setText('seo-schema-meta', [
        `${schema.items.length} ${schema.items.length === 1 ? 'item' : 'items'}`,
        schema.parseErrors ? `${schema.parseErrors} invalid` : '',
        schema.microdata.length ? `microdata: ${schema.microdata.join(', ')}` : '',
      ].filter(Boolean).join(', '));
      document.getElementById('seo-schema-list').replaceChildren(...schema.items.map(entry => {
        const details = createElement('details', `schema-item${entry.missing.length ? ' has-problem' : ''}`);
        const summary = createElement('summary', 'schema-head');
        summary.append(
          createElement('span', 'schema-type', entry.type),
          createElement('span', 'schema-summary', entry.summary[0] || ''),
          createElement('span', `schema-state ${entry.missing.length ? 'is-warn' : 'is-pass'}`,
            entry.missing.length ? `Missing ${entry.missing.join(', ')}`
              : (entry.recommended.length ? `Could add ${entry.recommended.join(', ')}`
                : (entry.checked ? 'Required properties present' : '')))
        );
        details.append(summary, createElement('pre', 'schema-json', entry.json));
        return details;
      }));

      // ---- Social ----
      const social = seo.social;
      setText('seo-og-title', social.ogTitle || seo.title || 'No title');
      setText('seo-og-description', social.ogDescription || seo.description || '');
      setText('seo-social-meta', [social.ogTitle && 'Open Graph', social.twitterCard && 'Twitter card'].filter(Boolean).join(' and ') || 'No sharing tags');
      const socialRows = () => [
        { label: 'og:title', value: social.ogTitle || 'Not set', state: social.ogTitle ? 'pass' : 'warn', wide: true },
        { label: 'og:description', value: social.ogDescription || 'Not set', state: social.ogDescription ? 'pass' : 'warn', wide: true },
        { label: 'og:image', value: social.ogImage || 'Not set', state: social.ogImage ? (this.ogImageState || 'pass') : 'warn', meta: this.ogImageNote || '', wide: true },
        { label: 'og:type', value: social.ogType || 'Not set', state: social.ogType ? 'pass' : 'info' },
        { label: 'og:url', value: social.ogUrl || 'Not set', state: social.ogUrl ? 'pass' : 'info' },
        { label: 'twitter:card', value: social.twitterCard || 'Not set', state: social.twitterCard ? 'pass' : 'info' },
        { label: 'twitter:image', value: social.twitterImage || (social.ogImage ? 'Falls back to og:image' : 'Not set'), state: social.twitterImage || social.ogImage ? 'pass' : 'info' },
      ];
      this.ogImageState = '';
      this.ogImageNote = '';
      renderChecks(document.getElementById('seo-social-checks'), socialRows());

      // The share image is added once it has loaded, so a broken URL leaves no empty frame; its real size is then checked.
      const shareCard = document.getElementById('seo-share-card');
      shareCard.querySelector('.share-image')?.remove();
      const imageSource = social.ogImage || social.twitterImage;
      if (imageSource) {
        try {
          const imageUrl = new URL(imageSource, this.url);
          if (imageUrl.protocol === 'https:') {
            const preview = createElement('img', 'share-image');
            preview.alt = '';
            preview.width = 160;
            preview.height = 84;
            preview.referrerPolicy = 'no-referrer';
            preview.onload = () => {
              shareCard.prepend(preview);
              const tooSmall = preview.naturalWidth < 600 || preview.naturalHeight < 315;
              this.ogImageState = tooSmall ? 'warn' : 'pass';
              this.ogImageNote = `${preview.naturalWidth} \u00D7 ${preview.naturalHeight}${tooSmall ? ', small: 1200 \u00D7 630 is recommended' : ''}`;
              renderChecks(document.getElementById('seo-social-checks'), socialRows());
            };
            preview.onerror = () => {
              this.ogImageState = 'fail';
              this.ogImageNote = 'the image did not load';
              renderChecks(document.getElementById('seo-social-checks'), socialRows());
            };
            // The image is read by the worker, without cookies, and shown from a copy: this
            // page itself never loads anything from an address a website chose.
            chrome.runtime.sendMessage({ type: 'FETCH_IMAGE', url: imageUrl.href, page: this.url })
              .then((image) => {
                if (image?.ok) preview.src = image.dataUrl;
                else preview.onerror();
              })
              .catch(() => preview.onerror());
          }
        } catch (_e) {
          // Not a usable URL: no preview.
        }
      }
    } catch (e) {
      const errorMessage = e.message || 'Unable to analyse this page';
      console.error('SEO analysis error:', errorMessage);
      errorNote.innerText = errorMessage;
      errorNote.hidden = false;
      this.seoInfoLoaded = false;
    } finally {
      setBusy('seo', false);
    }
  }

  // Link rows for the current filter. Broken-link results are merged in once checked.
  renderLinks() {
    const links = this.seoInfo?.links;
    if (!links) return;
    const filter = this.linkFilter || 'all';
    const results = this.linkResults || new Map();
    const isBroken = (link) => { const result = results.get(link.href); return result && !result.ok; };
    const visible = links.list.filter(link =>
      filter === 'all' ? true :
      filter === 'internal' ? link.internal :
      filter === 'external' ? !link.internal :
      filter === 'nofollow' ? link.nofollow : isBroken(link));

    const rows = visible.slice(0, 150).map(link => {
      const result = results.get(link.href);
      const item = createElement('li', `row${isBroken(link) ? ' has-problem' : ''}`);
      const main = createElement('span', 'row-main');
      main.append(createElement('span', 'row-title', link.text || '(no anchor text)'), createElement('span', 'row-sub', link.href));
      const side = createElement('span', 'row-side');
      const tags = [link.internal ? 'internal' : 'external', link.rel, link.count > 1 ? `${link.count} times` : ''].filter(Boolean).join(', ');
      side.append(createElement('span', 'row-facts', tags));
      if (result) {
        side.append(createElement('span', result.ok ? 'row-ok num' : 'row-problem num',
          result.status ? `${result.status}${result.redirected ? ', redirected' : ''}` : result.error));
      }
      item.append(main, side);
      return item;
    });
    const list = document.getElementById('seo-links-list');
    list.replaceChildren(...rows);
    if (visible.length === 0) list.append(createElement('li', 'row row-empty', 'No links match this filter.'));
    else if (visible.length > rows.length || links.truncated) {
      list.append(createElement('li', 'row row-empty', `Showing ${rows.length} of ${links.unique} unique links.`));
    }
  }

  // Asks the service worker for the status of every unique link, in batches so progress is visible.
  async checkBrokenLinks(button) {
    const links = this.seoInfo?.links?.list || [];
    if (!links.length || this.checkingLinks) return;
    this.checkingLinks = true;
    button.disabled = true;
    const status = document.getElementById('seo-links-status');
    this.linkResults = new Map();
    const urls = links.slice(0, 200).map(link => link.href);

    try {
      for (let start = 0; start < urls.length; start += 20) {
        status.innerText = `Checking ${Math.min(start + 20, urls.length)} of ${urls.length}`;
        const batch = await chrome.runtime.sendMessage({ type: 'CHECK_LINKS', urls: urls.slice(start, start + 20), page: this.url });
        if (!Array.isArray(batch)) throw new Error(batch?.error || 'The check could not run');
        batch.forEach(result => this.linkResults.set(result.url, result));
        this.renderLinks();
      }
      const broken = Array.from(this.linkResults.values()).filter(result => !result.ok).length;
      status.innerText = broken === 0
        ? `${urls.length} links checked, none broken`
        : `${broken} of ${urls.length} links did not answer with success`;
      const brokenFilter = document.getElementById('seo-links-filter-broken');
      brokenFilter.hidden = broken === 0;
      if (broken > 0) brokenFilter.click();
    } catch (e) {
      status.innerText = `Link check failed: ${e.message}`;
    } finally {
      this.checkingLinks = false;
      button.disabled = false;
    }
  }

  // Outlines elements in the inspected page with a stylesheet that the same button removes again.
  async toggleHighlight(button) {
    const kind = button.dataset.highlight;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [kind],
        func: (name) => {
          const id = `vantag-highlight-${name}`;
          const existing = document.getElementById(id);
          if (existing) { existing.remove(); return false; }
          const rules = {
            headings: [1, 2, 3, 4, 5, 6].map(level =>
              `h${level}{outline:2px solid #ca0b0a!important;outline-offset:2px!important}` +
              `h${level}::before{content:"H${level}"!important;margin-right:6px!important;padding:1px 5px!important;border-radius:3px!important;background:#ca0b0a!important;color:#fff!important;font:600 11px/1.4 system-ui,sans-serif!important;vertical-align:middle!important}`).join(''),
            nofollow: 'a[rel~="nofollow"],a[rel~="sponsored"],a[rel~="ugc"]{outline:2px dashed #ca0b0a!important;outline-offset:2px!important;background:rgba(202,11,10,.12)!important}',
            images: 'img:not([alt]){outline:4px solid #ca0b0a!important;outline-offset:-4px!important;filter:saturate(.3)!important}',
          };
          const style = document.createElement('style');
          style.id = id;
          style.textContent = rules[name] || '';
          document.documentElement.append(style);
          return true;
        },
      });
      button.setAttribute('aria-pressed', String(result));
    } catch (e) {
      console.warn('Highlight failed:', e.message);
    }
  }

  // Buttons inside the SEO tab: link filters, the broken-link check and the on-page highlights.
  initSeoTools() {
    document.querySelectorAll('.filter').forEach(button => {
      button.addEventListener('click', () => {
        this.linkFilter = button.dataset.filter;
        document.querySelectorAll('.filter').forEach(other => other.setAttribute('aria-pressed', String(other === button)));
        this.renderLinks();
      });
    });
    const check = document.getElementById('seo-links-check');
    check?.addEventListener('click', () => this.checkBrokenLinks(check));
    document.querySelectorAll('[data-highlight]').forEach(button => {
      button.addEventListener('click', () => this.toggleHighlight(button));
    });
  }

  async loadTechInfo() {
    setBusy('tech', true);
    this.techInfoLoaded = true;

    try {
      const startTime = performance.now();
      const techInfo = await this.cached('tech', () => TechInfo.load(this.url));
      const loadTime = Math.round(performance.now() - startTime);

      // Frameworks always shows, so an empty result is stated; the other rows only appear with findings.
      fillChips(document.getElementById('tech-frameworks'), techInfo.frameworks);
      ['ui', 'libraries', 'analytics', 'fonts', 'hosting'].forEach(group => {
        const value = document.getElementById(`tech-${group}`);
        const list = techInfo[group] || [];
        fillChips(value, list);
        value.closest('.info-item').hidden = list.length === 0;
      });

      // Server, with the language and databases the headers reveal
      const hasServer = techInfo.server && techInfo.server !== 'Unknown';
      document.getElementById('tech-server').innerText = hasServer ? techInfo.server : 'Not disclosed';

      const backend = [];
      if (techInfo.language && techInfo.language !== 'Unknown') backend.push(techInfo.language);
      if (techInfo.databases && techInfo.databases.length > 0) backend.push(techInfo.databases.join(', '));
      document.getElementById('tech-language').innerText = backend.join(', ');

      // Platform (CMS or site builder): only shown when one is identified.
      const platform = techInfo.platform || [];
      fillChips(document.getElementById('tech-platform'), platform);
      document.getElementById('tech-platform-row').hidden = platform.length === 0;

      console.log(`✓ Tech analysis completed in ${loadTime}ms`);
    } catch (e) {
      const errorMessage = e.message || 'Unable to analyze Tech Stack';
      console.error('Tech analysis error:', errorMessage);

      // Show error in fields
      ['tech-frameworks', 'tech-ui', 'tech-libraries', 'tech-analytics', 'tech-fonts', 'tech-hosting', 'tech-server'].forEach(id => {
        document.getElementById(id).innerText = 'Error loading data';
        document.getElementById(id).style.color = 'var(--color-poor-text)';
      });
    } finally {
      setBusy('tech', false);
    }
  }

  async loadA11yInfo() {
    setBusy('a11y', true);
    this.a11yInfoLoaded = true;

    try {
      const startTime = performance.now();
      const a11yInfo = await this.cached('a11y', () => A11yInfo.load(), info => !info.error);
      const loadTime = Math.round(performance.now() - startTime);

      // A page that cannot be scripted has no score: say so instead of showing a zero.
      const a11yError = document.getElementById('a11y-error');
      a11yError.innerText = a11yInfo.error || '';
      a11yError.hidden = !a11yInfo.error;
      document.getElementById('a11y-note').innerText = a11yInfo.checksNote || '';

      const levelEl = document.getElementById('a11y-level');
      levelEl.innerText = a11yInfo.complianceLevel || '-';
      if (a11yInfo.score === null || a11yInfo.score === undefined) {
        document.getElementById('a11y-score-text').innerText = '-';
        levelEl.style.color = '';
      } else {
        const a11yRating = a11yInfo.score >= 90 ? 'good' : a11yInfo.score >= 70 ? 'needs-improvement' : 'poor';
        this.updateCircleScore('a11y-score-circle', 'a11y-score-text', a11yInfo.score, a11yRating);
        levelEl.style.color = `var(--color-${a11yRating}-text)`;
      }

      // Update A11y Fix Suggestions
      const a11yFixContainer = document.getElementById('a11y-fix-suggestions');
      const a11yFixList = document.getElementById('a11y-fix-list');
      if (a11yFixContainer && a11yFixList) {
        const a11ySuggestions = a11yInfo.fixSuggestions || [];
        fillList(a11yFixList, a11ySuggestions);
        a11yFixContainer.hidden = a11ySuggestions.length === 0;
      }

      // Update Issues
      const issuesContainer = document.getElementById('a11y-issues-container');
      const issuesList = document.getElementById('a11y-issues-list');
      fillList(issuesList, a11yInfo.issues.map(issue => `${issue.category}: ${issue.text}`));
      issuesContainer.hidden = a11yInfo.issues.length === 0;

      // Update Good Practices
      const goodContainer = document.getElementById('a11y-good-container');
      const goodList = document.getElementById('a11y-good-list');
      fillList(goodList, a11yInfo.goodPractices);
      goodContainer.hidden = a11yInfo.goodPractices.length === 0;

      // Update Stats
      document.getElementById('a11y-stats-images').innerText = a11yInfo.stats.images;
      document.getElementById('a11y-stats-links').innerText = a11yInfo.stats.links;
      document.getElementById('a11y-stats-buttons').innerText = a11yInfo.stats.buttons;
      document.getElementById('a11y-stats-inputs').innerText = a11yInfo.stats.inputs;

      console.log(`✓ A11y analysis completed in ${loadTime}ms - Score: ${a11yInfo.score}`);
    } catch (e) {
      const errorMessage = e.message || 'Unable to analyze Accessibility';
      console.error('A11y analysis error:', errorMessage);
    } finally {
      setBusy('a11y', false);
    }
  }

  updateSEOScore(score) {
    const scoreText = document.getElementById('seo-score-text');
    const scoreCircle = document.getElementById('seo-score-circle');

    scoreText.innerText = score;

    // Calculate circle progress (circumference = 2 * π * r = 2 * π * 45 ≈ 283)
    const circumference = 2 * Math.PI * 45;
    const progress = (score / 100) * circumference;
    const dashoffset = circumference - progress;

    scoreCircle.style.strokeDasharray = circumference;
    scoreCircle.style.strokeDashoffset = dashoffset;

    // Color based on score
    const rating = score >= 80 ? 'good' : score >= 50 ? 'needs-improvement' : 'poor';
    scoreCircle.style.stroke = `var(--color-${rating})`;
    scoreText.style.color = `var(--color-${rating}-text)`;
  }

  updateCircleScore(circleId, textId, score, rating) {
    const scoreText = document.getElementById(textId);
    const scoreCircle = document.getElementById(circleId);

    scoreText.innerText = score;

    // Calculate circle progress
    const circumference = 2 * Math.PI * 45;
    const progress = (score / 100) * circumference;
    const dashoffset = circumference - progress;

    scoreCircle.style.strokeDasharray = circumference;
    scoreCircle.style.strokeDashoffset = dashoffset;

    // Color based on rating
    const colorMap = {
      'good': 'var(--color-good)',
      'needs-improvement': 'var(--color-needs-improvement)',
      'poor': 'var(--color-poor)'
    };

    const color = colorMap[rating] || 'var(--color-text-muted)';
    scoreCircle.style.stroke = color;
    scoreText.style.color = colorMap[rating] ? `var(--color-${rating}-text)` : color;
  }

  initStatus() {
    this.setStatus('Loading field data…');
  }

  initPage() {
    this.setPage(this.url);
  }

  initTimestamp() {
    const timestamp = document.getElementById('timestamp');
    if (!timestamp) {
      return;
    }

    timestamp.innerText = this.timestamp;
  }

  initMetrics() {
    if (!this._metrics?.lcp || !this._metrics?.cls || !this._metrics?.inp || !this._metrics?.fcp || !this._metrics?.ttfb) {
      return;
    }

    this.metrics.lcp = new LCP({
      local: this._metrics.lcp.value,
      rating: this._metrics.lcp.rating,
      background: this.background
    });
    this.metrics.cls = new CLS({
      local: this._metrics.cls.value,
      rating: this._metrics.cls.rating,
      background: this.background
    });
    this.metrics.inp = new INP({
      local: this._metrics.inp.value,
      rating: this._metrics.inp.rating,
      background: this.background
    });
    this.metrics.fcp = new FCP({
      local: this._metrics.fcp.value,
      rating: this._metrics.fcp.rating,
      background: this.background
    });
    this.metrics.ttfb = new TTFB({
      local: this._metrics.ttfb.value,
      rating: this._metrics.ttfb.rating,
      background: this.background
    });

    this.renderMetrics();
    this.renderVitalsFixSuggestions();
  }

  renderVitalsFixSuggestions() {
    const container = document.getElementById('vitals-fix-suggestions');
    const list = document.getElementById('vitals-fix-list');
    if (!container || !list) return;

    const suggestions = this.generateVitalsFixSuggestions();

    fillList(list, suggestions);
    container.hidden = suggestions.length === 0;
  }

  generateVitalsFixSuggestions() {
    const suggestions = [];
    const lcp = this._metrics?.lcp?.value;
    const cls = this._metrics?.cls?.value;
    const inp = this._metrics?.inp?.value;
    const fcp = this._metrics?.fcp?.value;
    const ttfb = this._metrics?.ttfb?.value;

    // LCP suggestions
    if (lcp !== undefined) {
      if (lcp > 4000) {
        suggestions.push(`LCP is ${(lcp / 1000).toFixed(1)}s (poor). Preload the LCP image with <link rel="preload" as="image">, optimize and compress images (WebP/AVIF), implement responsive images with srcset, and consider using an image CDN.`);
      } else if (lcp > 2500) {
        suggestions.push(`LCP is ${(lcp / 1000).toFixed(1)}s (needs improvement). Preload the hero image, remove render-blocking resources, and ensure the LCP element is not lazily loaded.`);
      }
    }

    // CLS suggestions
    if (cls !== undefined) {
      if (cls > 0.25) {
        suggestions.push(`CLS is ${cls.toFixed(2)} (poor). Reserve space for images and ads with width/height attributes or aspect-ratio CSS, avoid inserting content above existing content, and use font-display: optional to prevent layout shifts from web fonts.`);
      } else if (cls > 0.1) {
        suggestions.push(`CLS is ${cls.toFixed(2)} (needs improvement). Add explicit width and height attributes to images and videos, reserve space for dynamic content, and avoid injecting banners or ads above the fold.`);
      }
    }

    // INP suggestions
    if (inp !== undefined) {
      if (inp > 500) {
        suggestions.push(`INP is ${Math.round(inp)}ms (poor). Break up long JavaScript tasks into smaller chunks with setTimeout or requestIdleCallback, move heavy computation off the main thread with Web Workers, and debounce event handlers.`);
      } else if (inp > 200) {
        suggestions.push(`INP is ${Math.round(inp)}ms (needs improvement). Reduce the amount of JavaScript executing on user interaction, optimize event listeners, and consider using content-visibility: auto for off-screen content.`);
      }
    }

    // FCP suggestions
    if (fcp !== undefined) {
      if (fcp > 3000) {
        suggestions.push(`FCP is ${(fcp / 1000).toFixed(1)}s (poor). Eliminate render-blocking resources by inlining critical CSS and deferring non-critical stylesheets, reduce server response time, and preload critical fonts.`);
      } else if (fcp > 1800) {
        suggestions.push(`FCP is ${(fcp / 1000).toFixed(1)}s (needs improvement). Defer non-critical JavaScript, minimize unused CSS, and ensure text remains visible during webfont load with font-display: swap.`);
      }
    }

    // TTFB suggestions
    if (ttfb !== undefined) {
      if (ttfb > 800) {
        suggestions.push(`TTFB is ${(ttfb / 1000).toFixed(1)}s (poor). Use a CDN to serve content closer to users, enable caching on the server, optimize database queries, and consider edge rendering or static site generation.`);
      } else if (ttfb > 600) {
        suggestions.push(`TTFB is ${(ttfb / 1000).toFixed(1)}s (needs improvement). Enable Keep-Alive connections, use HTTP/2 or HTTP/3, and review server-side processing time.`);
      }
    }

    return suggestions;
  }

  initFieldData() {
    if (!this.url) {
      return;
    }

    const formFactor = this.options.preferPhoneField ? CrUX.FormFactor.PHONE : CrUX.FormFactor.DESKTOP;
    CrUX.load(this.url, formFactor).then(fieldData => {
      this.renderFieldData(fieldData, formFactor);
    }).catch(() => {
      this.setStatus('Local metrics only (field data unavailable)');
    });
  }

  setStatus(status) {
    const statusElement = document.getElementById('status');
    if (!statusElement) {
      return;
    }

    if (typeof status === 'string') {
      statusElement.innerText = status;
    } else {
      statusElement.replaceChildren(status);
    }
  }

  setPage(url) {
    const page = document.getElementById('page');
    if (!page) {
      return;
    }

    page.innerText = url;
    page.title = url;
  }

  setDevice(formFactor) {
    const deviceElement = document.querySelector('.device-icon');
    if (!deviceElement) {
      return;
    }

    deviceElement.classList.add(`device-${formFactor.toLowerCase()}`);
  }

  setHovercardText(metric, fieldData, formFactor = '') {
    const hovercard = document.querySelector(`#${metric.id} .hovercard`);
    const abbr = metric.abbr;
    const local = metric.formatValue(metric.local);
    const assessment = metric.rating;
    const strong = (value, className = '') => createElement('strong', className, String(value ?? ''));
    const parts = ['Your local ', strong(abbr), ' experience is ', strong(local, 'hovercard-local'), ' and rated ', strong(assessment, 'hovercard-local'), '.'];

    if (fieldData) {
      const assessmentIndex = metric.getAssessmentIndex(metric.rating);
      const density = metric.getDensity(assessmentIndex, 0);
      const scope = CrUX.isOriginFallback(fieldData) ? 'origin' : 'page';
      parts.push(' ', strong(density), ' of ', createElement('span', 'nowrap', 'real-user'), ` ${String(formFactor).toLowerCase()} `, strong(abbr),
        ` experiences on this ${scope} were also rated `, strong(assessment, 'hovercard-local'), '.');
    }

    hovercard.replaceChildren(...parts);
  }

  renderMetrics() {
    Object.values(this.metrics).forEach(this.renderMetric.bind(this));
  }

  renderMetric(metric) {
    const template = document.getElementById('metric-template');
    const fragment = template.content.cloneNode(true);
    const metricElement = fragment.querySelector('.metric-wrapper');
    const name = fragment.querySelector('.metric-name');
    const abbr = fragment.querySelector('.metric-abbr');
    const local = fragment.querySelector('.metric-performance-local');
    const localValue = fragment.querySelector('.metric-performance-local-value');
    const infoElement = fragment.querySelector('.info');
    const info = metric.getInfo() || '';
    const rating = metric.rating;

    metricElement.id = metric.id;
    name.innerText = metric.name;
    if (abbr) abbr.innerText = metric.abbr;
    local.style.marginLeft = metric.getRelativePosition(metric.local);
    localValue.innerText = metric.formatValue(metric.local);
    metricElement.classList.toggle(rating, !!rating);
    infoElement.title = info;
    infoElement.classList.toggle('hidden', info === '');

    // Append to metrics container instead of template parent
    const metricsContainer = document.querySelector('.metrics-container');
    metricsContainer.appendChild(fragment);

    requestAnimationFrame(_ => {
      // Check reversal before and after the transition is settled.
      this.checkReversal(metric);
      this.setHovercardText(metric);
    });
    this.whenSettled(metric).then(_ => this.checkReversal(metric));
  }

  checkReversal(metric) {
    const container = document.querySelector(`#${metric.id} .metric-performance`);
    const local = document.querySelector(`#${metric.id} .metric-performance-local`);
    const localValue = document.querySelector(`#${metric.id} .metric-performance-local-value`);

    const containerBoundingRect = container.getBoundingClientRect();
    const localValueBoundingRect = localValue.getBoundingClientRect();
    const isOverflow = localValueBoundingRect.right > containerBoundingRect.right;

    local.classList.toggle('reversed', isOverflow || local.classList.contains('reversed'));
  }

  renderFieldData(fieldData, formFactor) {
    if (CrUX.isOriginFallback(fieldData)) {
      const fragment = document.createDocumentFragment();
      const span = document.createElement('span');
      span.append('Page-level field data is not available', document.createElement('br'), 'Comparing local metrics to ',
        createElement('strong', '', `origin-level ${String(formFactor).toLowerCase()} field data`), ' instead');
      fragment.appendChild(span);
      this.setStatus(fragment);
      this.setPage(CrUX.getOrigin(fieldData));
    } else {
      this.setStatus(`Local metrics compared to ${formFactor.toLowerCase()} field data`);

      const normalizedUrl = CrUX.getNormalizedUrl(fieldData);
      if (normalizedUrl) {
        this.setPage(normalizedUrl);
      }
    }

    CrUX.getMetrics(fieldData).forEach(({ id, data }) => {
      const metric = this.metrics[id];
      if (!metric) {
        // The API may return additional metrics that we don't support.
        return;
      }

      metric.distribution = CrUX.getDistribution(data);

      const local = document.querySelector(`#${metric.id} .metric-performance-local`);
      local.style.marginLeft = metric.getRelativePosition(metric.local);

      ['good', 'needs-improvement', 'poor'].forEach((rating, i) => {
        const ratingElement = document.querySelector(`#${metric.id} .metric-performance-distribution-rating.${rating}`);

        ratingElement.innerText = metric.getDensity(i);
        ratingElement.style.setProperty('--rating-width', metric.getDensity(i, 2));
        ratingElement.style.setProperty('--min-rating-width', `${metric.MIN_PCT * 100}%`);
      });

      this.setDevice(formFactor);
      this.setHovercardText(metric, fieldData, formFactor);
      this.whenSettled(metric).then(_ => this.checkReversal(metric));
    });
  }

  whenSettled(metric) {
    const local = document.querySelector(`#${metric.id} .metric-performance-local`);
    return new Promise(resolve => {
      local.addEventListener('transitionend', resolve);
    });
  }

  // Results of an analysis are kept for the tab until it navigates, so closing and reopening
  // the popup shows them at once instead of repeating every lookup. The service worker drops
  // them when the tab loads a new document; a URL change or 10 minutes also retire them.
  async cached(name, load, worthKeeping = () => true) {
    const session = chrome.storage?.session;
    let key = null;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (session && tab?.id !== undefined) key = `analysis:${tab.id}:${name}`;
      const hit = key && (await session.get(key))[key];
      if (hit && hit.url === this.url && Date.now() - hit.at < 600000) return hit.data;
    } catch (_e) {
      // No cache available: analyse as usual.
    }

    const data = await load();
    if (key && worthKeeping(data)) {
      // A result too large for the session store is simply not kept.
      session.set({ [key]: { url: this.url, at: Date.now(), data } }).catch(() => {});
    }
    return data;
  }

  initFooterLinks() {
    const optionsLink = document.getElementById('open-options');

    if (optionsLink) {
      optionsLink.addEventListener('click', (e) => {
        e.preventDefault();
        chrome.runtime.openOptionsPage();
      });
    }
  }

  initExportButton() {
    const exportBtn = document.getElementById('export-report');
    if (!exportBtn) return;

    exportBtn.addEventListener('click', () => this.exportMarkdownReport());
  }

  async exportMarkdownReport() {
    const exportBtn = document.getElementById('export-report');
    const originalTitle = exportBtn?.title;

    try {
      if (exportBtn) {
        exportBtn.disabled = true;
        exportBtn.title = 'Loading all tabs…';
      }

      // Preload all tabs that haven't been loaded yet before exporting.
      // A tab that is still loading is waited for as well, not exported half-filled.
      await Promise.all([
        this.serverInfoLoaded ? this.pending.server : (this.pending.server = this.loadServerInfo()),
        this.dnsInfoLoaded ? this.pending.dns : (this.pending.dns = this.loadDNSInfo()),
        this.seoInfoLoaded ? this.pending.seo : (this.pending.seo = this.loadSEOInfo()),
        this.techInfoLoaded ? this.pending.tech : (this.pending.tech = this.loadTechInfo()),
        this.a11yInfoLoaded ? this.pending.a11y : (this.pending.a11y = this.loadA11yInfo()),
      ]);

      // Allow the DOM to settle after the last updates.
      await new Promise(resolve => requestAnimationFrame(resolve));

      const md = this.generateMarkdownReport();
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');

      const hostname = new URL(this.url).hostname.replace(/[^a-z0-9\-.]/gi, '_');
      const date = new Date().toISOString().split('T')[0];

      a.href = url;
      a.download = `web-vitals-report-${hostname}-${date}.md`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } finally {
      if (exportBtn) {
        exportBtn.disabled = false;
        exportBtn.title = originalTitle || 'Export report as Markdown';
      }
    }
  }

  generateMarkdownReport() {
    const url = this.url;
    const timestamp = this.timestamp || new Date().toLocaleString();
    const date = new Date().toISOString();

    // Everything below the headings comes from the analysed site (its HTML, headers, DNS
    // records, robots.txt): it is written as plain text, so it cannot add Markdown or HTML
    // of its own to the report.
    const mdText = (value, max = 600) => {
      const text = String(value ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim().slice(0, max);
      return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/[\\`*_{}\[\]()#+!|~]/g, '\\$&') || '-';
    };

    let md = `# Web Vitals Report\n\n`;
    md += `**URL:** ${mdText(url, 2000)}\n`;
    md += `**Date:** ${date}\n\n`;

    // --- Web Vitals ---
    md += `## Web Vitals\n\n`;
    md += `| Metric | Value | Rating |\n`;
    md += `|--------|-------|--------|\n`;

    const vitalNames = { lcp: 'LCP', cls: 'CLS', inp: 'INP', fcp: 'FCP', ttfb: 'TTFB' };
    Object.entries(vitalNames).forEach(([key, name]) => {
      const metric = this.metrics[key];
      if (metric) {
        md += `| ${name} | ${mdText(metric.formatValue(metric.local))} | ${mdText(metric.rating || 'N/A')} |\n`;
      } else {
        md += `| ${name} | - | Not loaded |\n`;
      }
    });
    md += `\n`;

    // --- Server Info ---
    md += `## Server Info\n\n`;
    const serverFields = [
      { id: 'server-ip', label: 'IP Address' },
      { id: 'server-hostname', label: 'Hostname' },
      { id: 'server-location', label: 'Location' },
      { id: 'server-country', label: 'Country' },
      { id: 'server-region', label: 'Region' },
      { id: 'server-timezone', label: 'Timezone' },
      { id: 'server-isp', label: 'ISP' },
      { id: 'server-org', label: 'Organization' },
      { id: 'server-asn', label: 'ASN' },
    ];
    const serverLoaded = this.serverInfoLoaded;
    if (serverLoaded) {
      md += `| Field | Value |\n`;
      md += `|-------|-------|\n`;
      serverFields.forEach(f => {
        const el = document.getElementById(f.id);
        md += `| ${f.label} | ${el ? mdText(el.innerText.trim().replace(/\s*\n+\s*/g, ', ')) : '-'} |\n`;
      });
    } else {
      md += `_Not loaded. Visit the Server Info tab to populate this section._\n`;
    }
    md += `\n`;

    // --- DNS Info ---
    md += `## DNS Info\n\n`;
    const dnsFields = [
      { id: 'dns-domain', label: 'Domain' },
      { id: 'dns-a-record', label: 'A Record' },
      { id: 'dns-aaaa-record', label: 'AAAA Record' },
      { id: 'dns-cname', label: 'CNAME' },
      { id: 'dns-mx', label: 'MX Records' },
      { id: 'dns-ns', label: 'NS' },
      { id: 'dns-txt', label: 'TXT Records' },
      { id: 'dns-soa', label: 'SOA' },
    ];
    if (this.dnsInfoLoaded) {
      md += `| Field | Value |\n`;
      md += `|-------|-------|\n`;
      dnsFields.forEach(f => {
        const el = document.getElementById(f.id);
        md += `| ${f.label} | ${el ? mdText(el.innerText.trim().replace(/\s*\n+\s*/g, ', ')) : '-'} |\n`;
      });
    } else {
      md += `_Not loaded. Visit the DNS Info tab to populate this section._\n`;
    }
    md += `\n`;

    // --- SEO Analysis ---
    md += `## SEO Analysis\n\n`;
    const seo = this.seoInfo;
    if (this.seoInfoLoaded && seo) {
      const cell = (value) => mdText(value ?? '-');
      const rows = [
        ['SEO score', `${seo.seoScore} / 100`],
        ['Indexability', seo.indexability.blockers.length ? `${seo.indexability.status}: ${seo.indexability.blockers.join(', ')}` : seo.indexability.status],
        ['HTTP status', seo.httpStatus || 'Unknown'],
        ['Title', `${seo.title} (${seo.titleLength} characters)`],
        ['Meta description', `${seo.description} (${seo.descriptionLength} characters)`],
        ['Canonical', `${seo.canonical.href || 'Not set'} (${seo.canonical.note})`],
        ['Meta robots', seo.robotsMeta || 'Not set'],
        ['X-Robots-Tag', seo.xRobotsTag || 'Not set'],
        ['robots.txt', seo.robots.status],
        ['Sitemap', seo.sitemap.found ? seo.sitemap.url : (seo.sitemap.unknown ? 'Could not be read' : 'Not found')],
        ['URL in sitemap', seo.sitemap.inSitemap === true ? 'Yes' : seo.sitemap.inSitemap === false ? 'No' : 'Unknown'],
        ['Language', seo.language || 'Not set'],
        ['Words', seo.wordCount],
        ['Headings', `${seo.h1Count} H1, ${seo.h2Count} H2, ${seo.headingOutline.length} in total`],
        ['Images', `${seo.images.total} (${seo.images.missingAlt} without alt, ${seo.images.oversized} oversized)`],
        ['Links', `${seo.links.internal} internal, ${seo.links.external} external, ${seo.links.nofollow} nofollow`],
        ['Structured data', seo.schema.types.join(', ') || 'None'],
        ['Open Graph', seo.social.ogTitle ? 'Present' : 'Missing'],
        ['Content in HTML source', seo.rendering.available ? `${Math.round(seo.rendering.wordShare * 100)}% of the text` : 'Unknown'],
      ];
      md += `| Field | Value |\n|-------|-------|\n`;
      rows.forEach(([label, value]) => { md += `| ${label} | ${cell(value)} |\n`; });

      md += `\n### Crawler access\n\n| Crawler | Access | Rule |\n|---------|--------|------|\n`;
      seo.robots.crawlers.forEach(crawler => {
        md += `| ${mdText(crawler.label)} | ${crawler.allowed === null ? 'Unknown' : (crawler.allowed ? 'Allowed' : 'Blocked')} | ${cell(crawler.rule || '-')} |\n`;
      });

      if (seo.issues.length) {
        md += `\n### To fix\n\n`;
        seo.issues.forEach(issue => { md += `- **${mdText(issue.title)}.** ${mdText(issue.fix)}\n`; });
      }
      const broken = Array.from((this.linkResults || new Map()).values()).filter(result => !result.ok);
      if (broken.length) {
        md += `\n### Broken links\n\n`;
        broken.forEach(result => { md += `- ${mdText(result.url, 2000)} (${mdText(result.status || result.error)})\n`; });
      }
    } else {
      md += `_Not loaded. Visit the SEO tab to populate this section._\n`;
    }
    md += `\n`;

    // --- Tech Stack ---
    md += `## Tech Stack\n\n`;
    if (this.techInfoLoaded) {
      const techFields = [
        { id: 'tech-frameworks', label: 'Frameworks' },
        { id: 'tech-ui', label: 'UI & Styling' },
        { id: 'tech-libraries', label: 'Libraries' },
        { id: 'tech-analytics', label: 'Analytics & Tools' },
        { id: 'tech-fonts', label: 'Fonts' },
        { id: 'tech-hosting', label: 'Hosting & CDN' },
        { id: 'tech-server', label: 'Server' },
        { id: 'tech-platform', label: 'Platform' },
      ];
      md += `| Field | Value |\n`;
      md += `|-------|-------|\n`;
      techFields.forEach(f => {
        const el = document.getElementById(f.id);
        // textContent, not innerText: the chips are flex items, and innerText would break the row.
        md += `| ${f.label} | ${el ? mdText(el.textContent) : '-'} |\n`;
      });
    } else {
      md += `_Not loaded. Visit the Tech Stack tab to populate this section._\n`;
    }
    md += `\n`;

    // --- Accessibility ---
    md += `## Accessibility\n\n`;
    if (this.a11yInfoLoaded) {
      const a11yScore = document.getElementById('a11y-score-text')?.innerText.trim() || '-';
      const a11yLevel = document.getElementById('a11y-level')?.innerText.trim() || '-';
      md += `| Score | ${mdText(a11yScore)} |\n`;
      md += `| Level | ${mdText(a11yLevel)} |\n\n`;

      const a11yStats = [
        { id: 'a11y-stats-images', label: 'Images' },
        { id: 'a11y-stats-links', label: 'Links' },
        { id: 'a11y-stats-buttons', label: 'Buttons' },
        { id: 'a11y-stats-inputs', label: 'Inputs' },
      ];
      md += `### Elements Scanned\n\n`;
      md += `| Element | Count |\n`;
      md += `|---------|-------|\n`;
      a11yStats.forEach(f => {
        const el = document.getElementById(f.id);
        md += `| ${f.label} | ${el ? mdText(el.innerText.trim().replace(/\s*\n+\s*/g, ', ')) : '-'} |\n`;
      });
    } else {
      md += `_Not loaded. Visit the A11y tab to populate this section._\n`;
    }
    md += `\n`;

    md += `---\n\n_Generated by Web Vitals Chrome Extension_\n`;

    return md;
  }

}

Promise.all([loadLocalMetrics(), getOptions(), getURL()]).then(([localMetrics, options, url]) => {
  window.popup = new Popup({ ...localMetrics, options, url });
});
