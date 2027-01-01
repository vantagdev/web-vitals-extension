# Web Vitals by Vantag

A Chrome extension that analyses the page you are visiting: **Core Web Vitals**, **SEO and indexability**, **server**, **DNS**, **technology stack** and **accessibility**, in one popup or in the side panel.

![The Web Vitals tab of the extension](media/store/screenshot-1-core-web-vitals.png)

It works on its own, with no account. Optionally it connects to a free account on [webvitals.vantag.dev](https://webvitals.vantag.dev) to follow a site over time.

## What it shows

| Tab | Contents |
|---|---|
| **Web Vitals** | LCP, CLS, INP, FCP and TTFB measured in your browser, placed on the real-user distribution from the Chrome UX Report when the site has field data |
| **Server** | IP address, location, provider and ASN; delivery (HTTP status, compression, HTTP/3, caching, CDN cache); security headers |
| **DNS** | A, AAAA, CNAME, MX, NS, SOA and TXT records, and subdomains found in public certificate logs |
| **SEO** | An on-page score with what to fix first, a search preview, and seven views: overview, indexing, headings, links, images, schema and social |
| **Tech stack** | Frameworks, analytics and tools, fonts, hosting and CDN, server software |
| **Accessibility** | A score from automated checks of images, links, buttons, inputs, headings and landmarks, with fix suggestions |

Details worth knowing:

- **SEO indexing** covers indexability (robots meta, `X-Robots-Tag`, canonical), access for search and AI crawlers in `robots.txt`, `llms.txt`, hreflang, the redirect chain, and the difference between the page source and the rendered page. Every figure is read from the page itself: there are no estimated or third-party metrics such as domain authority.
- **Accessibility** checks are automated DOM checks. They do not test colour contrast or keyboard behaviour and are not a WCAG verdict.
- **Field data** is only available for sites with enough Chrome traffic. Otherwise the tab says "Local metrics only".

Also in the popup header:

- **Export**: downloads a Markdown report of all six tabs. Tabs you have not opened are loaded first.
- **Side panel**: keeps the analysis open beside the page.
- **Light and dark theme**, remembered between sessions.

The toolbar badge shows at a glance whether the page passes the Core Web Vitals. The options page adds an on-page overlay, console logging, User Timing marks and the choice of comparing against phone field data.

## Connecting an account

Under the tabs, a line offers to connect the extension to an account on the panel, [webvitals.vantag.dev](https://webvitals.vantag.dev). **Accounts are by invitation for now.**

Once connected:

- the popup says whether the site you are visiting is one you follow, with its last score and a link to its report;
- you can follow the current site with one button; the panel then scans all its pages every week and keeps the history;
- if you turn it on, the extension sends the Core Web Vitals it measures on the sites you follow, so the panel keeps them over time.

To connect, press **Connect account**, copy the eight-character code the extension shows, and type it in the panel while signed in. Each code is made for one attempt, expires in 10 minutes and works once. You can disconnect from the extension's options or from **Account** in the panel.

The connection can read your list of sites, follow a site and send measurements. It cannot change your e-mail or password, remove sites or read your reports.

The panel is documented at [webvitals.vantag.dev/docs](https://webvitals.vantag.dev/docs).

## Privacy

**Without an account, nothing is sent to Vantag.** The analysis runs in your browser. To fill some tabs the extension asks these public services, and only when you open the tab that needs them:

| Service | Used for | What it receives |
|---|---|---|
| [Chrome UX Report API](https://developer.chrome.com/docs/crux) (Google) | Field data in Web Vitals | The page address without query string or fragment, or only its origin |
| [Google Public DNS](https://dns.google) | DNS records | The site's domain and the subdomains found |
| [crt.sh](https://crt.sh) | Subdomains | The site's root domain |
| [ipwho.is](https://ipwho.is), [ipinfo.io](https://ipinfo.io), [ipapi.is](https://ipapi.is) | Server location | The IP address of the site's server. The second and third are only asked if the one before fails |

As with any web request, each service sees your own IP address.

**With an account connected**, the extension talks to the panel to read your list of followed sites and, when you press the button, to follow a site. Sending measurements is **off until you tick "Send Core Web Vitals of the sites I follow"** in the options. When it is on, it sends the page address without its query string or fragment and five numbers (LCP, INP, CLS, FCP, TTFB), and only for pages of sites you follow. Pages of any other site are never sent.

The extension does not read form contents or passwords, does not keep a browsing history and carries no analytics. It never makes requests to addresses inside your own network.

The full text is in Vantag's [privacy policy](https://vantag.dev/privacy-policy/#web-vitals) and [terms of use](https://vantag.dev/terms-of-use/#web-vitals).

## Install

From the Chrome Web Store, or unpacked:

1. Clone this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Press **Load unpacked** and choose the project folder.

Chrome 123 or later is required.

## Development

```bash
git clone https://github.com/vantagdev/web-vitals-extension.git
cd web-vitals-extension
npm install
npm run build
npm run lint
```

`npm run build` copies the `web-vitals` library into `src/browser_action/web-vitals.js` and generates `web-vitals.content.js`, the same library as a plain script for pages. Both files are committed, so the extension loads without building.

To test against a panel running on your computer, set **Panel address** in the options to `http://localhost:8787`. Only the official panel or a local one is accepted.

### Layout

```
manifest.json
service_worker.js            badge, header capture, measurements sent to a connected account
src/
  browser_action/
    popup.html, popup.js     the six tabs, rendering and export
    core.css                 popup styles
    vitals.js                content script that collects the Web Vitals
    metric.js, crux.js       metric model and Chrome UX Report client
    server-info.js           server, delivery and security headers
    dns-info.js              DNS records and subdomains
    seo-info.js              on-page SEO and indexability
    tech-info.js             technology detection
    a11y-info.js             accessibility checks
    account-strip.js         the account line under the tabs
    viewer.css               on-page overlay
  inject/                    script injected into pages
  options/                   options page, including the account connection
  shared/
    account.js               pairing and calls to the panel
    net.js                   refuses addresses inside the user's network
    theme.js, tokens.css     theme and design tokens
media/store/                 Chrome Web Store screenshots and promotional images
```

### The Chrome UX Report key

`src/browser_action/crux.js` carries a Google API key. An extension runs entirely in the browser, so the key cannot be hidden; it is restricted to the Chrome UX Report API, which is free. If you fork the project, create your own key in Google Cloud Console and restrict it the same way.

## Version history

### 3.1.0
- Sending Core Web Vitals to a connected account is off until the user turns it on.
- New Chrome UX Report key: field data works again.
- Store screenshots and promotional images.

### 3.0.0
- Redesigned popup and side panel, with light and dark themes.
- SEO tab rebuilt around indexability: crawler access, `llms.txt`, hreflang, redirect chain, source against rendered page. Estimated authority metrics removed.
- Optional account on webvitals.vantag.dev: follow a site, see its score in the popup, send measurements.
- Network hardening: no requests to private addresses, stricter content scripts.

### 2.5.0
- Fix suggestions in Web Vitals, SEO and accessibility.
- Markdown export, side panel, persistent theme.

### 2.0.0
- Server, DNS, SEO, tech stack and accessibility tabs.

### 1.x
- The original Google Web Vitals extension: Core Web Vitals with badge and overlay.

## Credits and licence

This project is a fork of Google's [Web Vitals extension](https://github.com/GoogleChrome/web-vitals-extension) and uses the [`web-vitals`](https://github.com/GoogleChrome/web-vitals) library. It is not affiliated with or endorsed by Google.

[Apache 2.0](LICENSE). Maintained by [vantag.dev](https://vantag.dev/). Bugs and suggestions: [GitHub Issues](https://github.com/vantagdev/web-vitals-extension/issues).
