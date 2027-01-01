/*
 SEO Information Module
 Everything here is measured: the rendered DOM of the tab, the response headers
 the service worker captured, and files fetched from the site itself (robots.txt,
 sitemaps, llms.txt, the page source). There are no estimated or third-party metrics.
*/

const CRAWLERS = [
  { token: 'Googlebot', label: 'Googlebot', kind: 'Search' },
  { token: 'Bingbot', label: 'Bingbot', kind: 'Search' },
  { token: 'Google-Extended', label: 'Google-Extended', kind: 'AI training' },
  { token: 'GPTBot', label: 'GPTBot', kind: 'AI training' },
  { token: 'OAI-SearchBot', label: 'OAI-SearchBot', kind: 'AI search' },
  { token: 'ClaudeBot', label: 'ClaudeBot', kind: 'AI training' },
  { token: 'PerplexityBot', label: 'PerplexityBot', kind: 'AI search' },
];

// Properties Google documents as required for a rich result of each type.
const SCHEMA_REQUIRED = {
  Article: ['headline'],
  NewsArticle: ['headline'],
  BlogPosting: ['headline'],
  Product: ['name'],
  FAQPage: ['mainEntity'],
  BreadcrumbList: ['itemListElement'],
  Organization: ['name', 'url'],
  LocalBusiness: ['name', 'address'],
  WebSite: ['name', 'url'],
  Event: ['name', 'startDate', 'location'],
  Recipe: ['name', 'image'],
  VideoObject: ['name', 'description', 'thumbnailUrl', 'uploadDate'],
  JobPosting: ['title', 'description', 'datePosted', 'hiringOrganization'],
  Review: ['itemReviewed', 'author'],
  HowTo: ['name', 'step'],
};
const SCHEMA_RECOMMENDED = {
  Article: ['image', 'datePublished', 'author'],
  NewsArticle: ['image', 'datePublished', 'author'],
  BlogPosting: ['image', 'datePublished', 'author'],
  Product: ['image', 'offers'],
  Organization: ['logo'],
  LocalBusiness: ['telephone', 'openingHoursSpecification'],
  Event: ['endDate', 'image'],
};

const sendToWorker = (message, timeout = 10000) => Promise.race([
  chrome.runtime.sendMessage(message),
  new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), timeout)),
]).catch(error => ({ ok: false, status: 0, error: error.message }));

// The page being analysed. The worker needs it to refuse addresses inside the user's
// network when a public page names them.
let analysedPage = '';

const fetchResource = (url, accept, maxChars, timeout) =>
  sendToWorker({ type: 'FETCH_SEO_RESOURCE', url, accept, maxChars, page: analysedPage }, timeout);

const stripHash = (url) => String(url).split('#')[0];
const sameUrl = (a, b) => stripHash(a).replace(/\/$/, '') === stripHash(b).replace(/\/$/, '');
// X-Robots-Tag can scope a rule to one crawler ("bingbot: noindex"). Only the unscoped
// rules and the ones addressed to Googlebot count here; several header values arrive joined by commas.
function googleDirectives(value) {
  let scope = '';
  return String(value || '').split(',').map(part => {
    let directive = part.trim();
    const prefixed = directive.match(/^([a-z0-9_-]+)\s*:\s*(.*)$/i);
    // "max-snippet: 20" and "unavailable_after: date" are directives with a value, not crawler names.
    if (prefixed && !/^(max-snippet|max-image-preview|max-video-preview|unavailable_after)$/i.test(prefixed[1])) {
      scope = prefixed[1].toLowerCase();
      directive = prefixed[2];
    }
    return { scope, directive: directive.toLowerCase() };
  }).filter(rule => rule.scope === '' || rule.scope === 'googlebot').map(rule => rule.directive);
}
export const blocksIndexing = (value) => googleDirectives(value).some(directive => directive === 'noindex' || directive === 'none');

export class SEOInfo {
  static async load(url, localMetrics = null) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('Unable to access the current tab');
    // Chrome does not let extensions read its own pages, the Web Store or local files.
    if (!/^https?:/i.test(tab.url || url || '')) {
      throw new Error('This page cannot be analysed: open a website (http or https) and try again.');
    }
    const pageUrl = new URL(url);
    // The tab may have changed since the popup read its address: what is read below comes
    // from the tab, so the address must be the tab's too.
    if (tab.url && new URL(tab.url).origin !== pageUrl.origin) {
      throw new Error('The tab changed while the analysis was starting. Open the analysis again.');
    }
    analysedPage = tab.url || pageUrl.href;

    // The rendered page first: everything else is compared against it.
    const page = await extractPage(tab.id);

    const [navigation, source, robotsResponse, llmsResponse] = await Promise.all([
      sendToWorker({ type: 'GET_RESPONSE_HEADERS', url, tabId: tab.id, documentUrl: page.documentUrl }, 2000),
      fetchResource(stripHash(url), 'text/html,application/xhtml+xml', 3000000, 9000),
      fetchResource(`${pageUrl.origin}/robots.txt`, 'text/plain', 500000, 6000),
      fetchResource(`${pageUrl.origin}/llms.txt`, 'text/plain,text/markdown', 20000, 5000),
    ]);

    // Captured headers describe the response the browser actually got. Without
    // them (the worker missed the navigation) the re-fetched copy is used and labelled.
    const captured = navigation?.found === true;
    const headers = captured ? navigation.headers : (source.ok ? source.headers : {});
    const httpStatus = captured ? navigation.statusCode : (source.status || null);
    const headerSource = captured ? 'navigation' : (source.status ? 'refetch' : 'none');

    const robots = analyseRobots(robotsResponse, pageUrl);
    const [sitemap, hreflang] = await Promise.all([
      analyseSitemap(robots.sitemaps, pageUrl, url),
      analyseHreflang(page, url),
    ]);

    const canonical = analyseCanonical(page, url);
    const xRobotsTag = headers['x-robots-tag'] || '';
    const indexability = getIndexability({ page, xRobotsTag, robots, httpStatus, canonical, headerSource });
    const rendering = compareSource(source, page);
    const images = analyseImages(page.images);
    const links = analyseLinks(page.links);
    const schema = analyseSchema(page.schema);
    const llms = {
      found: llmsResponse.ok && !/^\s*</.test(llmsResponse.text || '') && (llmsResponse.text || '').trim().length > 0,
    };

    const facts = { page, url, pageUrl, robots, sitemap, hreflang, canonical, indexability, images, links, schema, httpStatus, localMetrics };
    const issues = findIssues(facts);

    return {
      url,
      domain: pageUrl.hostname,
      title: page.title,
      titleLength: page.title.length,
      description: page.description,
      descriptionLength: page.description.length,
      language: page.language,
      charset: page.charset,
      viewport: page.viewport,
      robotsMeta: [page.robots, page.googlebot && `googlebot: ${page.googlebot}`].filter(Boolean).join(' | '),
      xRobotsTag,
      metaRobotsBlocks: blocksIndexing(page.robots) || blocksIndexing(page.googlebot),
      xRobotsBlocks: blocksIndexing(xRobotsTag),
      httpStatus,
      headerSource,
      redirectChain: captured ? (navigation.redirectChain || []) : [],
      canonical,
      indexability,
      robots,
      sitemap,
      llms,
      hreflang,
      rendering,
      headingOutline: page.headingOutline,
      hasSkippedLevels: page.hasSkippedLevels,
      h1Count: page.h1Count,
      h2Count: page.h2Count,
      wordCount: page.wordCount,
      hasFavicon: page.hasFavicon,
      deprecatedTags: page.deprecatedTags,
      images,
      links,
      schema,
      social: {
        ogTitle: page.ogTitle, ogDescription: page.ogDescription, ogImage: page.ogImage, ogType: page.ogType,
        ogUrl: page.ogUrl, ogSiteName: page.ogSiteName,
        twitterCard: page.twitterCard, twitterTitle: page.twitterTitle,
        twitterDescription: page.twitterDescription, twitterImage: page.twitterImage,
      },
      issues,
      seoScore: scorePage(facts),
    };
  }
}

// ---------- robots.txt ----------

export function parseRobots(text) {
  const groups = [];
  const sitemaps = [];
  let current = null;
  let lastWasAgent = false;

  String(text).split(/\r?\n/).forEach(rawLine => {
    const line = rawLine.replace(/#.*$/, '').trim();
    const colon = line.indexOf(':');
    if (colon === -1) return;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === 'user-agent') {
      // Consecutive User-agent lines share one group; any other line ends the run.
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      // Only the product token counts: "Googlebot/2.1" and "Googlebot Mobile" are both googlebot.
      current.agents.push(value === '*' ? '*' : (value.match(/^[a-z_-]+/i) || [''])[0].toLowerCase());
      lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      if (current) current.rules.push({ allow: key === 'allow', path: value });
      lastWasAgent = false;
    } else if (key === 'sitemap') {
      if (value) sitemaps.push(value);
    }
    // Any other line (Crawl-delay, Host…) neither starts nor ends a group.
  });

  return { groups, sitemaps };
}

function rulesFor(robots, token) {
  const name = token.toLowerCase();
  // A crawler follows the groups that name it, and falls back to * only when none do.
  const own = robots.groups.filter(group => group.agents.includes(name));
  if (own.length) return { rules: own.flatMap(group => group.rules), group: token };
  const any = robots.groups.filter(group => group.agents.includes('*'));
  return { rules: any.flatMap(group => group.rules), group: any.length ? '*' : null };
}

// Both sides are compared percent-encoded with uppercase escapes, as crawlers do:
// "/café/" in the file matches the "/caf%C3%A9/" the browser reports.
function normalisePath(value) {
  let encoded = value;
  try {
    encoded = encodeURI(decodeURI(value));
  } catch (_e) {
    // Malformed escapes: compare as written.
  }
  return encoded.replace(/%[0-9a-f]{2}/gi, escape => escape.toUpperCase());
}

function ruleMatches(rawPattern, rawPath) {
  const pattern = normalisePath(rawPattern);
  const path = normalisePath(rawPath);
  const anchored = pattern.endsWith('$');
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split('*')
    .map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`).test(path);
}

export function robotsVerdict(robots, token, path) {
  const { rules, group } = rulesFor(robots, token);
  let best = null;
  rules.forEach(rule => {
    if (!rule.path || !ruleMatches(rule.path, path)) return; // an empty Disallow allows everything
    // The most specific (longest) rule wins; on a tie, Allow does.
    if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) {
      best = rule;
    }
  });
  return {
    allowed: !best || best.allow,
    rule: best ? `${best.allow ? 'Allow' : 'Disallow'}: ${best.path}` : '',
    group,
  };
}

function analyseRobots(response, pageUrl) {
  const path = pageUrl.pathname + pageUrl.search;
  // "allowed" is null when the rules could not be read: unknown is not the same as allowed.
  const withoutRules = (status, note, allowed) => ({
    status,
    note,
    valid: false,
    sitemaps: [],
    crawlers: CRAWLERS.map(crawler => ({ ...crawler, allowed, rule: '', group: null })),
    googlebotBlocked: false,
  });

  if (!response || response.status === 0) return withoutRules('Unknown', 'robots.txt could not be fetched, so crawl rules are unknown.', null);
  if (response.status >= 500 || response.status === 429) {
    return withoutRules('Server error', `robots.txt answered ${response.status}. Google treats this as "crawl nothing" until the file is reachable again.`, null);
  }
  if (!response.ok) return withoutRules('Not found', `robots.txt answered ${response.status}: every crawler is allowed.`, true);

  const text = response.text || '';
  if (/html/i.test(response.contentType || '') || /^\s*<(!doctype|html)/i.test(text)) {
    return withoutRules('Invalid', 'The robots.txt URL returns an HTML page, not a robots file: crawlers ignore it.', true);
  }

  const robots = parseRobots(text);
  const crawlers = CRAWLERS.map(crawler => ({ ...crawler, ...robotsVerdict(robots, crawler.token, path) }));
  return {
    status: 'Found',
    note: '',
    valid: true,
    sitemaps: robots.sitemaps,
    crawlers,
    googlebotBlocked: crawlers[0].allowed === false,
  };
}

// ---------- Sitemap ----------

const decodeXml = (value) => value.trim()
  .replace(/^<!\[CDATA\[|\]\]>$/g, '')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");

function parseSitemapXml(xml) {
  const isIndex = /<sitemapindex[\s>]/i.test(xml);
  const entries = [];
  const blocks = xml.match(isIndex ? /<sitemap[\s>][\s\S]*?<\/sitemap>/gi : /<url[\s>][\s\S]*?<\/url>/gi) || [];
  blocks.forEach(block => {
    const loc = block.match(/<loc>([\s\S]*?)<\/loc>/i);
    if (!loc) return;
    const lastmod = block.match(/<lastmod>([\s\S]*?)<\/lastmod>/i);
    entries.push({ loc: decodeXml(loc[1]), lastmod: lastmod ? decodeXml(lastmod[1]) : '' });
  });
  return { isIndex, entries };
}

const SITEMAP_LIMIT = 4000000;

async function readSitemap(location) {
  if (/\.gz($|\?)/i.test(location)) return { state: 'skipped' };
  const response = await fetchResource(location, 'application/xml,text/xml', SITEMAP_LIMIT, 7000);
  if (!response.ok) return { state: response.status === 404 || response.status === 410 ? 'missing' : 'failed' };
  const text = response.text || '';
  if (!/<(urlset|sitemapindex)[\s>]/i.test(text)) return { state: 'missing' };
  // A file cut at the size limit may hide the URL we are looking for.
  return { state: 'ok', truncated: text.length >= SITEMAP_LIMIT, ...parseSitemapXml(text) };
}

async function analyseSitemap(declared, pageUrl, url) {
  const fromRobots = declared.length > 0;
  const candidates = fromRobots
    ? declared.slice(0, 5)
    : [`${pageUrl.origin}/sitemap.xml`, `${pageUrl.origin}/sitemap_index.xml`, `${pageUrl.origin}/sitemap-index.xml`];
  const result = {
    found: false, declaredInRobots: fromRobots, url: '', isIndex: false,
    sitemapCount: 0, urlCount: 0, inSitemap: null, lastmod: '', scannedAll: declared.length <= 5, note: '',
    // True when a sitemap exists or may exist but could not be read: "not found" would be a guess.
    unknown: false,
  };

  // Every sitemap robots.txt declares is read; the guessed locations stop at the first that exists.
  const roots = [];
  for (const candidate of candidates) {
    const sitemap = await readSitemap(candidate);
    if (sitemap.state === 'ok') {
      roots.push({ url: candidate, ...sitemap });
      if (!fromRobots) break;
    } else if (sitemap.state === 'skipped') {
      result.note = 'A gzip-compressed sitemap was not read.';
      result.scannedAll = false;
      result.unknown = true;
    } else if (sitemap.state === 'failed' || fromRobots) {
      result.scannedAll = false;
      result.unknown = true;
    }
  }
  if (roots.length === 0) return result;

  Object.assign(result, { found: true, unknown: false, url: roots[0].url, isIndex: roots.some(root => root.isIndex) });
  const lookFor = (entries) => entries.find(entry => sameUrl(entry.loc, url));
  let hit = null;
  const children = [];
  roots.forEach(root => {
    if (root.truncated) result.scannedAll = false;
    if (root.isIndex) children.push(...root.entries);
    else {
      result.urlCount += root.entries.length;
      hit = hit || lookFor(root.entries);
    }
  });

  // Sitemap indexes: read a handful of child sitemaps, the likeliest first.
  if (children.length > 0) {
    result.sitemapCount = children.length;
    const section = pageUrl.pathname.split('/').filter(Boolean)[0] || '';
    const chosen = children
      .sort((a, b) => Number(section && b.loc.includes(section)) - Number(section && a.loc.includes(section)))
      .slice(0, 6);
    if (chosen.length < children.length) result.scannedAll = false;
    (await Promise.all(chosen.map(child => readSitemap(child.loc)))).forEach(child => {
      if (child.state !== 'ok' || child.truncated || child.isIndex) result.scannedAll = false;
      if (child.state !== 'ok') return;
      result.urlCount += child.entries.length;
      hit = hit || lookFor(child.entries);
    });
  }

  // "No" is only stated when everything was read in full.
  result.inSitemap = hit ? true : (result.scannedAll ? false : null);
  result.lastmod = hit?.lastmod || '';
  return result;
}

// ---------- Canonical, hreflang, indexability ----------

function analyseCanonical(page, url) {
  const result = { href: page.canonical, count: page.canonicalCount, status: 'missing', note: 'No canonical link on the page.' };
  if (!page.canonical) return result;
  if (page.canonicalCount > 1) {
    return { ...result, status: 'conflict', note: `${page.canonicalCount} canonical links found: search engines may ignore all of them.` };
  }
  try {
    const canonical = new URL(page.canonical);
    const current = new URL(stripHash(url));
    if (sameUrl(canonical.href, current.href)) return { ...result, status: 'self', note: 'Points to this URL.' };
    if (canonical.origin === current.origin && canonical.pathname.replace(/\/$/, '') === current.pathname.replace(/\/$/, '')) {
      return { ...result, status: 'parameters', note: 'Same page without its URL parameters.' };
    }
    return { ...result, status: 'other', note: 'Points to a different URL: that URL is the one that gets indexed.' };
  } catch (_e) {
    return { ...result, status: 'invalid', note: 'The canonical URL is not valid.' };
  }
}

const HREFLANG_CODE = /^(x-default|[a-z]{2,3}(-[a-z]{4})?(-([a-z]{2}|\d{3}))?)$/i;

async function analyseHreflang(page, url) {
  const seen = new Set();
  const entries = page.hreflangs.map(entry => {
    const problems = [];
    if (!HREFLANG_CODE.test(entry.hreflang)) problems.push('Invalid language code');
    if (!/^https?:\/\//i.test(entry.rawHref)) problems.push('URL is not absolute');
    const key = entry.hreflang.toLowerCase();
    if (seen.has(key)) problems.push('Duplicate code');
    seen.add(key);
    return { ...entry, isSelf: sameUrl(entry.href, url), returnLink: null, problems };
  });
  const result = {
    entries,
    hasXDefault: seen.has('x-default'),
    hasSelf: entries.some(entry => entry.isSelf),
  };
  if (entries.length === 0) return result;

  // Return links: each alternate must list this page back, or the pair is ignored.
  const others = [];
  entries.forEach(entry => {
    if (!entry.isSelf && /^https?:/i.test(entry.href) && !others.some(other => sameUrl(other.href, entry.href))) others.push(entry);
  });
  await Promise.all(others.slice(0, 6).map(async entry => {
    const response = await fetchResource(stripHash(entry.href), 'text/html', 600000, 6000);
    if (!response.ok || !response.text) return;
    const doc = new DOMParser().parseFromString(response.text, 'text/html');
    const back = Array.from(doc.querySelectorAll('link[rel~="alternate"][hreflang]')).some(link => {
      try {
        return sameUrl(new URL(link.getAttribute('href'), response.finalUrl || entry.href).href, url);
      } catch (_e) {
        return false;
      }
    });
    entries.filter(other => sameUrl(other.href, entry.href)).forEach(other => {
      other.returnLink = back;
      if (!back) other.problems.push('No return link');
    });
  }));
  return result;
}

function getIndexability({ page, xRobotsTag, robots, httpStatus, canonical, headerSource }) {
  const blockers = [];
  // Only the status the browser itself received is evidence. A fresh request without
  // cookies can be refused by bot protection while the visitor got a 200.
  const badStatus = httpStatus && (httpStatus < 200 || httpStatus >= 300);
  if (badStatus && headerSource === 'navigation') blockers.push(`HTTP status ${httpStatus}`);
  if (blocksIndexing(page.robots)) blockers.push('noindex in meta robots');
  if (blocksIndexing(page.googlebot)) blockers.push('noindex in meta googlebot');
  if (blocksIndexing(xRobotsTag)) blockers.push('noindex in X-Robots-Tag');
  if (robots.googlebotBlocked) blockers.push('Blocked by robots.txt');
  if (canonical.status === 'other') blockers.push('Canonical points to another URL');

  return {
    indexable: blockers.length === 0,
    status: blockers.length === 0 ? 'Indexable' : 'Not indexable',
    blockers,
    // Unknown inputs are stated, so "Indexable" is never claimed on missing evidence.
    caveats: [
      !httpStatus && 'HTTP status unknown',
      badStatus && headerSource !== 'navigation' && `a fresh request answered ${httpStatus}; reload the page to confirm`,
      headerSource !== 'navigation' && 'X-Robots-Tag of this page load not seen',
      robots.status === 'Unknown' && 'robots.txt not checked',
      robots.status === 'Server error' && 'robots.txt is failing, so crawling may be paused',
    ].filter(Boolean),
  };
}

// ---------- Source vs rendered ----------

function compareSource(source, page) {
  if (!source?.ok || !source.text) {
    return { available: false, note: source?.status ? `The source could not be read (HTTP ${source.status}).` : 'The source could not be fetched.' };
  }
  const doc = new DOMParser().parseFromString(source.text, 'text/html');
  doc.querySelectorAll('script, style, noscript, template').forEach(node => node.remove());
  const text = (selector, attribute) => {
    const node = doc.querySelector(selector);
    return ((attribute ? node?.getAttribute(attribute) : node?.textContent) || '').replace(/\s+/g, ' ').trim();
  };
  const words = (doc.body?.textContent || '').split(/\s+/).filter(Boolean).length;
  const rawCanonical = text('link[rel="canonical"]', 'href');
  let canonical = rawCanonical;
  try {
    if (rawCanonical) canonical = new URL(rawCanonical, source.finalUrl).href;
  } catch (_e) {
    // Keep the raw value.
  }

  // Counted like the rendered page counts them: web links only, no in-page anchors or mailto.
  const sourceLinks = Array.from(doc.querySelectorAll('a[href]')).filter(anchor => {
    const href = anchor.getAttribute('href').trim();
    return href && !href.startsWith('#') && !/^(javascript|mailto|tel|sms|data|blob):/i.test(href);
  }).length;

  const rows = [
    ['Title', text('title'), page.title.replace(/\s+/g, ' ')],
    ['Meta description', text('meta[name="description" i]', 'content'), page.description.replace(/\s+/g, ' ')],
    ['Canonical', canonical, page.canonical],
    ['Meta robots', text('meta[name="robots" i]', 'content'), page.robots],
    ['H1 headings', String(doc.querySelectorAll('h1').length), String(page.h1Count)],
    ['Links', String(sourceLinks), String(page.links.total)],
    ['Words', String(words), String(page.wordCount)],
  ].map(([label, raw, rendered]) => ({ label, raw, rendered, same: raw === rendered }));

  // Counts drift a little between a logged-out fetch and the live tab; only a large gap means JavaScript builds the content.
  const drift = (raw, rendered) => Math.abs(raw - rendered) > Math.max(10, rendered * 0.25);
  rows[5].same = !drift(Number(rows[5].raw), Number(rows[5].rendered));
  rows[6].same = !drift(Number(rows[6].raw), Number(rows[6].rendered));

  const wordShare = page.wordCount > 0 ? Math.min(1, words / page.wordCount) : 1;
  const critical = rows.slice(0, 5).filter(row => !row.same).map(row => row.label);
  return {
    available: true,
    rows,
    wordShare,
    dependsOnJs: wordShare < 0.5 || critical.length > 0,
    critical,
    redirected: !!source.redirected && !sameUrl(source.finalUrl, page.url),
    finalUrl: source.finalUrl,
  };
}

// ---------- Images, links, structured data ----------

function analyseImages(images) {
  const list = images.list.map(image => {
    const problems = [];
    if (!image.hasAlt) problems.push('No alt attribute');
    if (!image.hasDimensions) problems.push('No width and height');
    if (image.width > 0 && image.naturalWidth > image.width * 2.5 && image.naturalWidth - image.width > 400) {
      problems.push(`Served ${image.naturalWidth}px wide, shown at ${image.width}px`);
    }
    if (image.bytes > 300000) problems.push(`Heavy: ${Math.round(image.bytes / 1024)} KB`);
    if (/^(jpe?g|png|gif|bmp)$/.test(image.format) && image.bytes > 100000) problems.push(`${image.format.toUpperCase()} could be WebP or AVIF`);
    return { ...image, problems };
  });
  // Worst first, so the 60 rows shown are the ones worth opening.
  list.sort((a, b) => (b.problems.length - a.problems.length) || (b.bytes - a.bytes));
  const count = (text) => list.filter(image => image.problems.some(problem => problem.startsWith(text))).length;
  return {
    total: images.total,
    missingAlt: images.missingAlt,
    emptyAlt: images.emptyAlt,
    noDimensions: count('No width'),
    oversized: count('Served'),
    heavy: count('Heavy'),
    legacyFormat: list.filter(image => image.problems.some(problem => problem.includes('could be'))).length,
    totalBytes: list.reduce((sum, image) => sum + image.bytes, 0),
    truncated: images.total > list.length,
    list,
  };
}

function analyseLinks(links) {
  return {
    ...links,
    nofollow: links.list.filter(link => link.nofollow).length,
    sponsored: links.list.filter(link => /\bsponsored\b/.test(link.rel)).length,
    ugc: links.list.filter(link => /\bugc\b/.test(link.rel)).length,
    emptyAnchor: links.list.filter(link => !link.text).length,
    truncated: links.unique > links.list.length,
  };
}

function analyseSchema(schema) {
  const items = [];
  const visit = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 4) return;
    if (Array.isArray(node)) { node.forEach(child => visit(child, depth)); return; }
    if (Array.isArray(node['@graph'])) node['@graph'].forEach(child => visit(child, depth + 1));
    if (!node['@type']) return;

    const types = [].concat(node['@type']).map(String);
    const has = (key) => node[key] !== undefined && node[key] !== null && node[key] !== '';
    const missing = [...new Set(types.flatMap(type => SCHEMA_REQUIRED[type] || []))].filter(key => !has(key));
    const recommended = [...new Set(types.flatMap(type => SCHEMA_RECOMMENDED[type] || []))].filter(key => !has(key));
    // Product needs at least one of these three to be eligible.
    if (types.includes('Product') && !has('offers') && !has('review') && !has('aggregateRating')) {
      missing.push('offers, review or aggregateRating');
    }
    const summary = ['name', 'headline', 'url', 'datePublished'].filter(has)
      .map(key => `${key}: ${typeof node[key] === 'object' ? JSON.stringify(node[key]) : node[key]}`.slice(0, 120));
    let json = '';
    try {
      json = JSON.stringify(node, null, 2);
      if (json.length > 6000) json = `${json.slice(0, 6000)}\n… (truncated)`;
    } catch (_e) {
      json = '';
    }
    // Only types with a rule set above are judged; the rest are listed without a verdict.
    const checked = types.some(type => SCHEMA_REQUIRED[type]);
    items.push({ type: types.join(', '), missing, recommended, checked, summary, json });
  };
  schema.blocks.forEach(block => visit(block, 0));

  return {
    items,
    types: [...new Set(items.map(item => item.type))],
    parseErrors: schema.parseErrors,
    microdata: schema.microdata,
    hasAny: items.length > 0 || schema.microdata.length > 0,
  };
}

// ---------- Issues and score ----------

function findIssues({ page, robots, sitemap, hreflang, canonical, indexability, images, links, schema, pageUrl }) {
  const issues = [];
  const add = (level, title, fix) => issues.push({ level, title, fix });

  indexability.blockers.forEach(blocker => add('fail', `Not indexable: ${blocker}`,
    'If this page should rank, remove this block. If it is meant to stay out of search, nothing to do.'));
  if (pageUrl.protocol !== 'https:') add('fail', 'Page is not served over HTTPS', 'Serve the site over HTTPS and redirect HTTP to it.');

  if (!page.title) add('fail', 'Missing title', 'Add a unique <title> of 30 to 60 characters with the main topic first.');
  else if (page.title.length < 30) add('warn', `Title is short (${page.title.length} characters)`, 'Aim for 30 to 60 characters: say what the page is about and add the brand.');
  else if (page.title.length > 60) add('warn', `Title is long (${page.title.length} characters)`, 'Search results cut titles at about 60 characters. Put the important words first.');

  if (!page.description) add('warn', 'Missing meta description', 'Add a meta description of 120 to 160 characters that summarises the page.');
  else if (page.description.length < 120) add('warn', `Meta description is short (${page.description.length} characters)`, 'Use 120 to 160 characters so the snippet fills its two lines.');
  else if (page.description.length > 160) add('warn', `Meta description is long (${page.description.length} characters)`, 'Search results cut descriptions at about 160 characters.');

  if (page.h1Count === 0) add('fail', 'No H1 heading', 'Add one H1 that states the topic of the page.');
  else if (page.h1Count > 1) add('warn', `${page.h1Count} H1 headings`, 'Keep one H1 and turn the others into H2.');
  if (page.hasSkippedLevels) add('warn', 'Heading levels are skipped', 'Go down one level at a time (H2 then H3), so the outline is readable by assistive tech and crawlers.');

  if (canonical.status === 'missing') add('warn', 'No canonical link', 'Add <link rel="canonical"> with the preferred URL of this page.');
  if (canonical.status === 'conflict' || canonical.status === 'invalid') add('fail', 'Canonical is not usable', canonical.note);

  if (!page.viewport) add('fail', 'No viewport meta tag', 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> for mobile rendering.');
  if (!page.language) add('warn', 'No lang attribute on <html>', 'Declare the page language, for example <html lang="en">.');

  if (images.missingAlt > 0) add('warn', `${images.missingAlt} of ${images.total} images have no alt attribute`, 'Describe informative images; give decorative ones an empty alt="".');
  if (links.emptyAnchor > 0) add('warn', `${links.emptyAnchor} links have no anchor text`, 'Give each link visible text or an aria-label, so its destination is understood.');
  if (links.internal === 0) add('warn', 'No internal links', 'Link to related pages of the site so crawlers and visitors can continue.');

  if (!schema.hasAny) add('warn', 'No structured data', 'Add JSON-LD (Organization, Article, Product, BreadcrumbList…) to be eligible for rich results.');
  if (schema.parseErrors > 0) add('fail', `${schema.parseErrors} JSON-LD block${schema.parseErrors === 1 ? ' is' : 's are'} not valid JSON`, 'Fix the syntax: an invalid block is ignored entirely.');
  schema.items.filter(item => item.missing.length).forEach(item =>
    add('warn', `${item.type}: missing ${item.missing.join(', ')}`, 'Required for this type to qualify for a rich result.'));

  if (robots.status === 'Invalid' || robots.status === 'Server error') add('fail', `robots.txt: ${robots.status.toLowerCase()}`, robots.note);
  if (sitemap.unknown) add('warn', 'The sitemap could not be read', 'robots.txt declares a sitemap that did not load or is compressed: check that it answers with XML.');
  else if (!sitemap.found) add('warn', 'No XML sitemap found', 'Publish a sitemap and declare it in robots.txt with a Sitemap: line.');
  else if (sitemap.inSitemap === false && indexability.indexable) add('warn', 'This URL is not in the sitemap', 'Add indexable pages to the sitemap so they are discovered and refreshed sooner.');

  if (hreflang.entries.length > 0) {
    if (!hreflang.hasSelf) add('warn', 'hreflang has no self-reference', 'List this page itself among its language alternates.');
    if (!hreflang.hasXDefault && hreflang.entries.length > 1) add('warn', 'hreflang has no x-default', 'Add an x-default alternate for visitors whose language is not covered.');
    const broken = hreflang.entries.filter(entry => entry.problems.length);
    if (broken.length) add('warn', `${broken.length} hreflang ${broken.length === 1 ? 'entry has' : 'entries have'} problems`, 'See the Indexing section: invalid codes, relative URLs or missing return links make the pair ignored.');
  }

  if (!page.ogTitle || !page.ogImage) add('warn', 'Open Graph tags are incomplete', 'Add og:title, og:description and og:image so shared links show a proper card.');
  if (page.wordCount < 100) add('warn', `Very little text (${page.wordCount} words)`, 'Pages with almost no text give search engines little to understand.');

  // Failures first; the order within a level is the order of checks above.
  return issues.sort((a, b) => Number(b.level === 'fail') - Number(a.level === 'fail'));
}

function scorePage({ page, pageUrl, robots, sitemap, hreflang, canonical, indexability, images, links, schema, localMetrics }) {
  let score = 0;
  const between = (value, min, max) => value >= min && value <= max;

  if (page.title) score += 5 + (between(page.title.length, 30, 60) ? 7 : 2);
  if (page.description) score += 4 + (between(page.description.length, 120, 160) ? 6 : 2);
  score += page.h1Count === 1 ? 8 : (page.h1Count > 1 ? 4 : 0);
  if (!page.hasSkippedLevels && page.headingOutline.length > 0) score += 2;
  if (['self', 'parameters', 'other'].includes(canonical.status)) score += 6;
  if (page.language) score += 4;
  if (page.viewport) score += 6;
  score += images.total > 0 ? Math.round(((images.total - images.missingAlt) / images.total) * 8) : 8;
  if (schema.hasAny) score += schema.items.some(item => item.missing.length) || schema.parseErrors ? 3 : 6;
  score += [page.ogTitle, page.ogDescription, page.ogImage].filter(Boolean).length * 2;
  if (links.internal > 0) score += 4;
  score += page.wordCount >= 300 ? 4 : (page.wordCount >= 100 ? 2 : 0);
  if (page.hasFavicon) score += 2;
  if (pageUrl.protocol === 'https:') score += 6;
  if (sitemap.found) score += sitemap.inSitemap === false ? 2 : 4;
  if (robots.valid) score += 2;
  if (hreflang.entries.every(entry => entry.problems.length === 0)) score += 2;

  // Core Web Vitals of this visit: 8 points, half credit while a value is unknown.
  const vital = (metric, good, poor, points) => {
    const value = localMetrics?.[metric]?.value;
    if (value === undefined || value === null) return points / 2;
    return value <= good ? points : (value <= poor ? points / 2 : 0);
  };
  score += vital('lcp', 2500, 4000, 3) + vital('cls', 0.1, 0.25, 2) + vital('inp', 200, 500, 3);

  score = Math.max(0, Math.min(100, Math.round(score)));
  // A page that cannot be indexed has no search value, however tidy its markup.
  return indexability.indexable ? score : Math.min(score, 30);
}

// ---------- In-page extraction ----------

async function extractPage(tabId) {
  let results;
  try {
    results = await chrome.scripting.executeScript({ target: { tabId }, func: extractPageData });
  } catch (e) {
    throw new Error('This page cannot be analysed (browser pages and the Web Store block extensions).', { cause: e });
  }
  if (!results?.[0]?.result) throw new Error('This page cannot be analysed (browser pages and the Web Store block extensions).');
  return results[0].result;
}

// Serialised and run inside the page: it must be self-contained.
function extractPageData() {
  const meta = (selector) => (document.querySelector(selector)?.getAttribute('content') || '').trim();
  const data = { url: location.href };
  data.documentUrl = performance.getEntriesByType('navigation')[0]?.name || location.href;

  data.title = (document.title || '').trim();
  data.description = meta('meta[name="description" i]');
  data.robots = meta('meta[name="robots" i]');
  data.googlebot = meta('meta[name="googlebot" i]');
  data.viewport = meta('meta[name="viewport" i]');
  data.language = document.documentElement.getAttribute('lang') || '';
  data.charset = document.characterSet || '';

  const canonicals = document.querySelectorAll('link[rel~="canonical" i][href]');
  data.canonicalCount = new Set(Array.from(canonicals, link => link.href)).size;
  data.canonical = canonicals[0]?.href || '';

  ['Title', 'Description', 'Image', 'Type', 'Url'].forEach(key => {
    data[`og${key}`] = meta(`meta[property="og:${key.toLowerCase()}"]`);
  });
  data.ogSiteName = meta('meta[property="og:site_name"]');
  ['Card', 'Title', 'Description', 'Image'].forEach(key => {
    data[`twitter${key}`] = meta(`meta[name="twitter:${key.toLowerCase()}"], meta[property="twitter:${key.toLowerCase()}"]`);
  });

  // Headings
  const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6'));
  let lastLevel = 0;
  data.hasSkippedLevels = false;
  data.headingOutline = headings.slice(0, 300).map(heading => {
    const level = Number(heading.tagName[1]);
    if (lastLevel > 0 && level > lastLevel + 1) data.hasSkippedLevels = true;
    lastLevel = level;
    return { level, text: heading.textContent.replace(/\s+/g, ' ').trim().slice(0, 200) };
  });
  data.h1Count = headings.filter(heading => heading.tagName === 'H1').length;
  data.h2Count = headings.filter(heading => heading.tagName === 'H2').length;

  // hreflang
  data.hreflangs = Array.from(document.querySelectorAll('link[rel~="alternate" i][hreflang][href]')).slice(0, 80).map(link => ({
    hreflang: link.getAttribute('hreflang').trim(),
    href: link.href,
    rawHref: link.getAttribute('href').trim(),
  }));

  // Images, with the transfer size the browser recorded for each
  const sizes = new Map();
  try {
    performance.getEntriesByType('resource').forEach(entry => {
      sizes.set(entry.name, entry.encodedBodySize || entry.transferSize || 0);
    });
  } catch (_e) { /* resource timing unavailable */ }
  const images = Array.from(document.images);
  data.images = {
    total: images.length,
    missingAlt: images.filter(image => !image.hasAttribute('alt')).length,
    emptyAlt: images.filter(image => image.hasAttribute('alt') && image.alt.trim() === '').length,
    list: images.slice(0, 150).map(image => {
      const src = image.currentSrc || image.src || '';
      const rect = image.getBoundingClientRect();
      const style = getComputedStyle(image);
      const extension = (src.split(/[?#]/)[0].match(/\.([a-z0-9]{3,4})$/i) || [])[1] || (src.startsWith('data:image/') ? src.slice(11, src.indexOf(';')) : '');
      return {
        src: src.startsWith('data:') ? 'data: (inline image)' : src,
        alt: (image.getAttribute('alt') || '').slice(0, 160),
        hasAlt: image.hasAttribute('alt'),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        naturalWidth: image.naturalWidth,
        naturalHeight: image.naturalHeight,
        // Reserved space avoids layout shift: attributes or a CSS aspect-ratio both count.
        hasDimensions: (image.hasAttribute('width') && image.hasAttribute('height')) || style.aspectRatio !== 'auto',
        lazy: image.loading === 'lazy',
        format: extension.toLowerCase().replace('svg+xml', 'svg'),
        bytes: sizes.get(src) || 0,
      };
    }),
  };

  // Links: one row per destination, counted once
  const byHref = new Map();
  let total = 0;
  let internal = 0;
  let external = 0;
  document.querySelectorAll('a[href]').forEach(anchor => {
    const raw = anchor.getAttribute('href').trim();
    if (!raw || raw.startsWith('#') || /^(javascript|mailto|tel|sms|data|blob):/i.test(raw)) return;
    let url;
    try { url = new URL(raw, location.href); } catch (_e) { return; }
    if (!/^https?:$/.test(url.protocol)) return;
    total++;
    const isInternal = url.hostname === location.hostname;
    if (isInternal) internal++; else external++;
    const href = url.href.split('#')[0];
    const rel = (anchor.getAttribute('rel') || '').toLowerCase();
    const text = (anchor.textContent.replace(/\s+/g, ' ').trim()
      || anchor.getAttribute('aria-label') || anchor.getAttribute('title')
      || anchor.querySelector('img[alt]')?.getAttribute('alt') || '').trim().slice(0, 120);
    const known = byHref.get(href);
    if (known) {
      known.count++;
      if (!known.text && text) known.text = text;
    } else {
      byHref.set(href, { href, text, rel, internal: isInternal, nofollow: /\b(nofollow|sponsored|ugc)\b/.test(rel), count: 1 });
    }
  });
  data.links = { total, internal, external, unique: byHref.size, list: Array.from(byHref.values()).slice(0, 400) };

  // Structured data
  const blocks = [];
  let parseErrors = 0;
  document.querySelectorAll('script[type="application/ld+json" i]').forEach(script => {
    if (blocks.length >= 30 || script.textContent.length > 300000) return;
    try { blocks.push(JSON.parse(script.textContent)); } catch (_e) { parseErrors++; }
  });
  data.schema = {
    blocks,
    parseErrors,
    microdata: [...new Set(Array.from(document.querySelectorAll('[itemscope][itemtype]'),
      node => node.getAttribute('itemtype').split('/').pop()))].slice(0, 30),
  };

  const bodyText = document.body ? (document.body.innerText || document.body.textContent || '') : '';
  data.wordCount = bodyText.split(/\s+/).filter(Boolean).length;
  data.hasFavicon = !!document.querySelector('link[rel~="icon" i], link[rel="apple-touch-icon" i]');
  data.deprecatedTags = ['center', 'font', 'marquee', 'frameset', 'meta[name="keywords" i]']
    .filter(selector => document.querySelector(selector));

  return data;
}
