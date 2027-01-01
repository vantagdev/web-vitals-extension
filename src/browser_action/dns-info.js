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

// Numeric DNS record types as returned by the dns.google JSON API.
const RECORD_TYPES = { A: 1, NS: 2, CNAME: 5, SOA: 6, MX: 15, TXT: 16, AAAA: 28 };

// Record types that live on the registrable domain rather than on each host.
const ZONE_LEVEL_TYPES = ['MX', 'NS', 'TXT', 'SOA'];

const DNS_TIMEOUT_MS = 2000;
// crt.sh is slow and unreliable; it gets its own budget and never blocks DNS.
const SUBDOMAIN_BUDGET_MS = 4000;
const MAX_SUBDOMAINS = 5;

// Second-level labels that act as public suffixes under each country TLD.
// A hand-picked subset of the Public Suffix List: shipping the full list is
// not worth it for a popup, and a miss only degrades to the old behaviour.
const SECOND_LEVEL_BY_TLD = {
  uk: 'co org ac gov me ltd plc net sch nhs',
  au: 'com net org edu gov id asn',
  nz: 'co net org govt ac school geek gen',
  jp: 'co ne or ac go ad ed gr lg',
  kr: 'co or ne go ac re',
  cn: 'com net org gov edu ac',
  hk: 'com net org gov edu idv',
  tw: 'com net org gov edu idv',
  sg: 'com net org gov edu',
  my: 'com net org gov edu',
  ph: 'com net org gov edu',
  vn: 'com net org gov edu',
  th: 'co or ac go in',
  id: 'co or ac go web',
  in: 'co net org gen firm ind ac edu gov res',
  pk: 'com org net gov edu',
  bd: 'com org net gov edu',
  il: 'co org ac gov net',
  tr: 'com org net gov edu',
  ae: 'co net org gov ac',
  sa: 'com org net gov edu',
  eg: 'com org net gov edu',
  za: 'co org net gov ac web',
  ng: 'com org net gov edu',
  ke: 'co or ne go ac',
  es: 'com org nom gob edu',
  pt: 'com org gov edu',
  pl: 'com net org edu gov',
  ua: 'com org net gov edu',
  br: 'com net org gov edu',
  mx: 'com org gob edu net',
  ar: 'com org gob gov edu net',
  co: 'com org net edu gov nom',
  pe: 'com org net gob edu nom',
  ve: 'com org net co gob edu web info',
  uy: 'com org net gub edu',
  py: 'com org net gov edu',
  bo: 'com org net gob edu',
  ec: 'com org net gob edu fin med',
  cl: 'gob gov',
  cr: 'co or ac go ed fi sa',
  do: 'com org net gob edu',
  gt: 'com org net gob edu',
  pa: 'com org net gob edu'
};

// Hosting platforms where every customer gets their own label, so the
// customer label is part of the registrable domain.
const HOSTED_SUFFIXES = [
  'github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'vercel.app',
  'netlify.app', 'web.app', 'firebaseapp.com', 'herokuapp.com',
  'blogspot.com', 'azurewebsites.net', 'cloudfront.net', 'onrender.com',
  'fly.dev', 'surge.sh', 'glitch.me'
];

const PUBLIC_SUFFIXES = new Set(HOSTED_SUFFIXES);
for (const [tld, labels] of Object.entries(SECOND_LEVEL_BY_TLD)) {
  for (const label of labels.split(' ')) PUBLIC_SUFFIXES.add(`${label}.${tld}`);
}

const HOSTNAME_PATTERN = /^(?:[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?\.)+[a-z0-9-]+$/;

export class DNSInfo {
  constructor(url) {
    this.url = url;
    this.hostname = this.extractHostname(url);
  }

  extractHostname(url) {
    try {
      const urlObj = new URL(url);
      return urlObj.hostname;
    } catch (e) {
      return null;
    }
  }

  async fetchWithTimeout(url, options = {}, timeout = DNS_TIMEOUT_MS) {
    // A caller-supplied signal (shared deadline) is combined with the
    // per-request timeout instead of being replaced by it.
    const { signal, ...rest } = options;
    const timeoutSignal = AbortSignal.timeout(timeout);
    return fetch(url, {
      ...rest,
      signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
    });
  }

  // True for IPv4/IPv6 literals and single-label hosts such as "localhost",
  // which have no registrable domain and no certificate-transparency history.
  isIPOrLocal(hostname = this.hostname) {
    if (!hostname) return true;
    const host = hostname.replace(/\.$/, '');
    if (host.includes(':') || host.startsWith('[')) return true;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
    return !host.includes('.') || host.endsWith('.localhost');
  }

  // Throws on network errors, timeouts and non-2xx responses so the caller
  // can tell "no such record" (null) apart from "lookup failed".
  async resolveRecords(recordType, name = this.hostname) {
    const response = await this.fetchWithTimeout(
      `https://dns.google/resolve?name=${encodeURIComponent(name)}&type=${recordType}`,
      {
        method: 'GET',
        headers: {
          'Accept': 'application/dns-json'
        }
      }
    );

    if (!response.ok) {
      throw new Error(`DNS resolver returned HTTP ${response.status}`);
    }

    const data = await response.json();
    return data.Answer || null;
  }

  // Lenient variant kept for callers that only want "records or nothing".
  async queryDNS(recordType, name = this.hostname) {
    try {
      return await this.resolveRecords(recordType, name);
    } catch (e) {
      return null;
    }
  }

  // `recordType` (e.g. 'A', 'MX') restricts the output to answers of that
  // type: resolvers put the whole CNAME chain in the answer section, and
  // without the filter the CNAME target would be shown as the A/MX/TXT value.
  formatRecords(records, format = 'simple', recordType = null) {
    const typeCode = recordType ? RECORD_TYPES[recordType] : null;
    const matching = (records || []).filter(r => !typeCode || r.type === typeCode);

    if (matching.length === 0) {
      return 'N/A';
    }

    if (format === 'simple') {
      return matching.map(r => r.data).join(', ');
    }

    if (format === 'mx') {
      return matching
        .sort((a, b) => {
          const priorityA = parseInt(a.data.split(' ')[0]) || 0;
          const priorityB = parseInt(b.data.split(' ')[0]) || 0;
          return priorityA - priorityB;
        })
        .map(r => r.data)
        .join('\n');
    }

    if (format === 'txt') {
      return matching.map(r => r.data.replace(/"/g, '')).join('\n');
    }

    return matching.map(r => r.data).join('\n');
  }

  async getDNSInfo() {
    if (!this.hostname) {
      throw new Error('DNS lookup failed: invalid URL');
    }

    const rootDomain = this.getRootDomain();
    const types = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT', 'SOA'];

    // Subdomain discovery runs alongside the DNS queries. It never rejects
    // and is capped by its own deadline, so it cannot fail the lookup.
    const subdomainsPromise = this.discoverSubdomainsQuick();

    const settled = await Promise.allSettled(
      types.map(type =>
        this.resolveRecords(type, ZONE_LEVEL_TYPES.includes(type) ? rootDomain : this.hostname)
      )
    );

    // One failed record type degrades to 'N/A'; only when every query failed
    // is it a real outage worth surfacing as an error.
    const failures = settled.filter(r => r.status === 'rejected').map(r => r.reason);
    if (failures.length === settled.length) {
      const timedOut = failures.every(e => e?.name === 'TimeoutError' || e?.name === 'AbortError');
      throw new Error(
        timedOut ? 'DNS lookup timed out' : 'DNS lookup failed: network error',
        { cause: failures[0] }
      );
    }

    const [aRecords, aaaaRecords, cnameRecords, mxRecords, nsRecords, txtRecords, soaRecords] =
      settled.map(r => (r.status === 'fulfilled' ? r.value : null));

    // Detect CNAMEs from A/AAAA responses when direct CNAME query returns empty.
    // DNS servers often include the CNAME chain in the answer section of A queries.
    const detectedCNAMEs = this.extractCNAMEsFromAnswers(cnameRecords, aRecords, aaaaRecords);

    return {
      domain: this.hostname,
      rootDomain,
      aRecord: this.formatRecords(aRecords, 'simple', 'A'),
      aaaaRecord: this.formatRecords(aaaaRecords, 'simple', 'AAAA'),
      cname: detectedCNAMEs,
      mx: this.formatRecords(mxRecords, 'mx', 'MX'),
      ns: this.formatRecords(nsRecords, 'list', 'NS'),
      txt: this.formatRecords(txtRecords, 'txt', 'TXT'),
      soa: this.formatRecords(soaRecords, 'simple', 'SOA'),
      subdomains: await subdomainsPromise,
      failedRecordTypes: types.filter((_, i) => settled[i].status === 'rejected')
    };
  }

  extractCNAMEsFromAnswers(cnameRecords, aRecords, aaaaRecords) {
    const cnames = new Set();

    // Direct CNAME answers
    if (cnameRecords && cnameRecords.length > 0) {
      cnameRecords.forEach(r => {
        if (r.type === 5) cnames.add(r.data);
      });
    }

    // CNAMEs embedded in A/AAAA responses
    [aRecords, aaaaRecords].forEach(records => {
      if (records && records.length > 0) {
        records.forEach(r => {
          if (r.type === 5) cnames.add(r.data);
        });
      }
    });

    if (cnames.size === 0) return 'N/A';
    return Array.from(cnames).join(', ');
  }

  // Best-effort lookup in certificate-transparency logs. Always resolves
  // (never rejects) within SUBDOMAIN_BUDGET_MS, returning [] when crt.sh is
  // slow, down or has nothing.
  async discoverSubdomainsQuick() {
    if (this.isIPOrLocal()) return [];

    const rootDomain = this.getRootDomain();
    const hostname = this.hostname.toLowerCase().replace(/\.$/, '');
    // One deadline shared by the crt.sh request and the follow-up A lookups.
    const deadline = AbortSignal.timeout(SUBDOMAIN_BUDGET_MS);

    try {
      const response = await this.fetchWithTimeout(
        `https://crt.sh/?q=${encodeURIComponent(rootDomain)}&output=json`,
        { headers: { 'Accept': 'application/json' }, signal: deadline },
        SUBDOMAIN_BUDGET_MS
      );

      if (!response.ok) return [];

      const data = await response.json();
      if (!Array.isArray(data) || data.length === 0) return [];

      // Extract unique subdomains from certificate entries.
      const uniqueSubs = new Set();
      data.forEach(entry => {
        const rawName = entry.name_value || '';
        rawName.split('\n').forEach(name => {
          const clean = name.trim().toLowerCase().replace(/\.$/, '');
          // name_value also carries wildcards and e-mail addresses.
          if (!clean || clean.includes('*') || !HOSTNAME_PATTERN.test(clean)) return;
          if (clean === rootDomain || clean === hostname) return;
          if (clean.endsWith('.' + rootDomain)) {
            uniqueSubs.add(clean);
          }
        });
      });

      // crt.sh returns rows in no stable order; sort (shallowest first, then
      // alphabetically) so the same site always shows the same subdomains.
      const candidates = Array.from(uniqueSubs)
        .sort((a, b) => a.split('.').length - b.split('.').length || a.localeCompare(b))
        .slice(0, MAX_SUBDOMAINS);
      if (candidates.length === 0) return [];

      // Resolve each discovered subdomain to its A record (parallel with short timeout)
      const results = await Promise.all(
        candidates.map(sub => this.resolveSubdomainIP(sub, deadline))
      );

      return results.filter(r => r !== null);
    } catch (_e) {
      return [];
    }
  }

  async discoverSubdomains() {
    // Full subdomain discovery (deprecated, kept for compatibility)
    return this.discoverSubdomainsQuick();
  }

  // Registrable domain (eTLD+1): blog.example.co.uk -> example.co.uk,
  // user.github.io -> user.github.io. IPs and localhost are returned as-is.
  getRootDomain() {
    if (!this.hostname) return this.hostname;
    if (this.isIPOrLocal()) return this.hostname;

    const parts = this.hostname.toLowerCase().replace(/\.$/, '').split('.');
    const suffixLabels = PUBLIC_SUFFIXES.has(parts.slice(-2).join('.')) ? 2 : 1;

    // The hostname is itself a public suffix (e.g. "github.io"): nothing to trim.
    if (parts.length <= suffixLabels) return parts.join('.');
    return parts.slice(-(suffixLabels + 1)).join('.');
  }

  async resolveSubdomainIP(subdomain, signal) {
    try {
      const response = await this.fetchWithTimeout(
        `https://dns.google/resolve?name=${encodeURIComponent(subdomain)}&type=A`,
        { headers: { 'Accept': 'application/dns-json' }, signal },
        1500
      );

      if (!response.ok) return null;

      const data = await response.json();
      if (!data.Answer || data.Answer.length === 0) return null;

      const ips = data.Answer
        .filter(r => r.type === 1)
        .map(r => r.data)
        .join(', ');

      if (!ips) return null;

      return {
        subdomain: subdomain,
        type: 'A',
        value: ips
      };
    } catch (_e) {
      return null;
    }
  }

  static async load(url) {
    const dnsInfo = new DNSInfo(url);
    return await dnsInfo.getDNSInfo();
  }
}
