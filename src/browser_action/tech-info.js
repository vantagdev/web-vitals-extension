/*
 Tech Stack Information Module
 Detects technologies used on the current page
*/

import { getDocumentUrl } from './server-info.js';

export class TechInfo {
    static async load(url) {
        try {
            // Get active tab to extract tech information
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

            if (!tab?.id) {
                throw new Error('Unable to access current tab');
            }

            // Execute script in the page to extract DOM-based tech data
            const results = await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                func: extractTechData,
                world: 'MAIN', // We need access to the main world to check window variables
            });

            if (!results || !results[0]) {
                throw new Error('Unable to extract tech data');
            }

            const domData = results[0].result;

            // Fetch headers for Server/Backend info
            const headerData = await fetchHeaders(url);

            const unique = (...lists) => [...new Set(lists.flat().filter(Boolean))];

            return {
                frameworks: unique(domData.frameworks, headerData.frameworks),
                ui: unique(domData.ui),
                libraries: unique(domData.libraries),
                analytics: unique(domData.analytics),
                fonts: unique(domData.fonts),
                server: headerData.server,
                hosting: unique(headerData.hosting),
                language: headerData.language,
                platform: unique(domData.platform, headerData.platform),
                databases: headerData.databases,
            };

        } catch (error) {
            console.error('Tech Info error:', error);
            // Return empty data on error to avoid breaking the UI
            return {
                frameworks: [],
                ui: [],
                libraries: [],
                analytics: [],
                fonts: [],
                server: 'Unknown',
                hosting: [],
                language: 'Unknown',
                platform: [],
                databases: [],
            };
        }
    }
}

async function fetchHeaders(url) {
    const data = {
        server: 'Unknown',
        language: 'Unknown',
        platform: [],
        frameworks: [],
        hosting: [],
        databases: [],
    };

    try {
        // Use chrome.debugger API to get actual response headers
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

        if (!tab?.id) {
            throw new Error('Unable to access current tab');
        }

        // Try to get headers from webRequest API stored in background
        // This is a simpler approach than debugger API
        const response = await chrome.runtime.sendMessage({
            type: 'GET_RESPONSE_HEADERS',
            url: url,
            tabId: tab.id,
            documentUrl: await getDocumentUrl(tab.id),
        });

        if (response && response.headers) {
            const headers = response.headers;

            // Server
            const serverHeader = headers['server'];
            if (serverHeader) {
                data.server = serverHeader;
            }

            // X-Powered-By (Language/CMS)
            const poweredBy = headers['x-powered-by'];
            if (poweredBy) {
                if (poweredBy.includes('PHP')) {
                    data.language = poweredBy;
                } else if (poweredBy.includes('ASP.NET')) {
                    data.language = 'ASP.NET';
                } else if (poweredBy.includes('Express')) {
                    data.server = `Express (Node.js)`;
                    data.language = 'Node.js';
                } else if (poweredBy.includes('Next.js')) {
                    data.frameworks.push('Next.js');
                    data.language = 'Node.js';
                } else if (/astro|nuxt|remix|hono|fastify|django|rails|laravel|flask/i.test(poweredBy)) {
                    data.frameworks.push(poweredBy);
                }
            }

            // Hosting and CDN, from the headers each provider adds to its responses.
            const HOSTS = [
                ['x-vercel-id', 'Vercel'], ['x-nf-request-id', 'Netlify'], ['cf-ray', 'Cloudflare'],
                ['x-github-request-id', 'GitHub Pages'], ['x-amz-cf-id', 'Amazon CloudFront'], ['fly-request-id', 'Fly.io'],
                ['x-render-origin-server', 'Render'], ['x-railway-request-id', 'Railway'], ['x-fastly-request-id', 'Fastly'],
                ['x-azure-ref', 'Azure Front Door'], ['x-shopify-stage', 'Shopify'],
                ['x-wix-request-id', 'Wix'], ['x-kinsta-cache', 'Kinsta'], ['x-wp-engine', 'WP Engine'],
                ['x-akamai-transformed', 'Akamai'], ['x-deno-ray', 'Deno Deploy'], ['x-bunny-cache', 'bunny.net'],
            ];
            HOSTS.forEach(([header, name]) => {
                if (headers[header] !== undefined && !data.hosting.includes(name)) data.hosting.push(name);
            });
            if (/^cache-/.test(headers['x-served-by'] || '') && !data.hosting.includes('Fastly')) data.hosting.push('Fastly');
            if (/cloudflare/i.test(serverHeader || '') && !data.hosting.includes('Cloudflare')) data.hosting.push('Cloudflare');
            if (headers['cf-cache-status'] !== undefined && headers['server'] === 'cloudflare' && /pages\.dev/.test(url)) data.hosting.push('Cloudflare Pages');

            // X-Generator (CMS)
            const generator = headers['x-generator'];
            if (generator) {
                data.platform.push(generator);
            }

            // Additional language detection from content-type
            const contentType = headers['content-type'];
            if (contentType) {
                if (contentType.includes('application/json') && data.language === 'Unknown') {
                    data.language = 'API/JSON';
                }
            }
        }

    } catch (e) {
        console.warn('Failed to fetch headers:', e);
        // Fallback: try basic detection from URL and DOM
        try {
            const urlObj = new URL(url);

            // Common backend patterns from URL
            if (urlObj.pathname.includes('.php')) {
                data.language = 'PHP';
            } else if (urlObj.pathname.includes('.asp') || urlObj.pathname.includes('.aspx')) {
                data.language = 'ASP.NET';
            } else if (urlObj.pathname.includes('.jsp')) {
                data.language = 'Java';
            }
        } catch (urlError) {
            // URL parsing failed, keep defaults
        }
    }

    return data;
}

// Runs in the page's MAIN world, so it must be self-contained.
// Every probe is a cheap, read-only check: a global, a DOM marker left by the
// framework's compiler, a script URL, or a CSS custom property.
function extractTechData() {
    const data = {
        platform: [],
        frameworks: [],
        ui: [],
        libraries: [],
        analytics: [],
        fonts: [],
    };

    const add = (category, name, version) => {
        if (!name) return;
        const clean = typeof version === 'string' || typeof version === 'number' ? String(version).trim() : '';
        const label = clean && /^r?\d/.test(clean) && clean.length < 16 ? `${name} ${clean}` : name;
        const list = data[category];
        // One entry per technology: "React 19" replaces "React", but "React Router" is its own entry.
        const index = list.findIndex(item =>
            item === name || (item.startsWith(`${name} `) && /^r?\d/.test(item.slice(name.length + 1))));
        if (index === -1) list.push(label);
        else if (label.length > list[index].length) list[index] = label;
    };

    // A global only counts when a script defined it: an element with id="wp" also shows up on window.
    const own = (value) => value !== undefined && value !== null && !(value instanceof Element) && !(value instanceof HTMLCollection);

    // A probe must never break the others (pages redefine globals in odd ways).
    const probe = (fn) => {
        try { fn(); } catch (_e) { /* ignore this probe */ }
    };
    const has = (selector) => {
        try { return !!document.querySelector(selector); } catch (_e) { return false; }
    };
    const w = window;

    // ---- Evidence gathered once ----
    const scriptSrcs = Array.from(document.scripts, s => s.src || '').join('\n');
    const linkHrefs = Array.from(document.querySelectorAll('link[href]'), l => l.href || '').join('\n');
    // Resource timing also covers chunks and images the page loaded at runtime.
    let loaded = '';
    try {
        loaded = performance.getEntriesByType('resource').slice(0, 600).map(entry => entry.name).join('\n');
    } catch (_e) { /* not available */ }
    const assets = `${scriptSrcs}\n${linkHrefs}\n${loaded}`;
    const generator = (document.querySelector('meta[name="generator" i]')?.content || '').trim();
    const rootStyle = getComputedStyle(document.documentElement);
    const bodyStyle = document.body ? getComputedStyle(document.body) : rootStyle;
    const cssVar = (name) => (rootStyle.getPropertyValue(name) || bodyStyle.getPropertyValue(name) || '').trim();

    // Attribute-name and class prefixes that compilers leave on elements
    // (data-astro-cid-x, data-v-x, _ngcontent-x, svelte-x, ...). Sample the DOM once.
    const attrPrefixes = new Set();
    const classHints = new Set();
    // Tested against attribute names; each pattern is specific enough to avoid
    // matching a site's own data-* attributes (data-v alone is not Vue).
    const ATTR_MARKS = [
        ['astro', /^data-astro-/], ['vue', /^data-v-[0-9a-f]{6,}$/], ['vue-ssr', /^data-server-rendered$/],
        ['angular', /^_ng(content|host)-/], ['sveltekit', /^data-sveltekit-/], ['svelte', /^data-svelte-h$/],
        ['alpine', /^(x-data|x-init|x-show|x-bind:|x-on:)/], ['htmx', /^(hx-(get|post|put|delete|patch|trigger|target|swap|boost)|data-hx-)/],
        ['livewire', /^wire:/], ['phoenix', /^phx-/], ['turbo', /^data-turbo(-|$)/], ['stimulus', /^data-controller$/],
        ['solid', /^data-hk$/], ['qwik', /^q:/], ['radix', /^data-radix-/], ['headlessui', /^data-headlessui-/],
        ['react-legacy', /^data-react(root|id)$/], ['framer', /^data-framer-/], ['aos', /^data-aos$/],
        ['swiper', /^data-swiper-/], ['bootstrap', /^data-bs-/], ['webflow', /^data-wf-/], ['elementor', /^data-elementor-/],
    ];
    const CLASS_MARKS = [
        ['astro', /^astro-[a-z0-9]{6,}$/i],
        ['svelte', /^svelte-[a-z0-9]{5,}$/],
        ['emotion', /^css-[a-z0-9]{5,}$/],
        ['styled', /^sc-[a-zA-Z0-9]{5,}$/],
        ['mui', /^Mui[A-Z]/],
        ['antd', /^ant-(btn|layout|menu|row|col|card|form|input|table|modal)/],
        ['chakra', /^chakra-/],
        ['mantine', /^mantine-/],
        ['swiper', /^swiper(-|$)/],
        ['splide', /^splide(__|$)/],
        ['slick', /^slick-(slider|track|slide)/],
        ['elementor', /^elementor(-|$)/],
        ['wpblock', /^wp-block-/],
        ['webflow', /^w-layout-/],
        ['framer', /^framer-[a-zA-Z0-9]{5,}$/],
        ['vuetify', /^v-application/],
        ['quasar', /^q-(page|layout|btn|toolbar|header)/],
        ['element', /^el-(button|input|form|menu|table|dialog|row|col)(-|$)/],
        ['uikit', /^uk-(container|grid|navbar|button|card|section)/],
        ['styledjsx', /^jsx-\d{6,}$/],
    ];
    probe(() => {
        const elements = document.querySelectorAll('*');
        const limit = Math.min(elements.length, 4000);
        for (let i = 0; i < limit; i++) {
            const el = elements[i];
            const names = el.getAttributeNames();
            for (let j = 0; j < names.length; j++) {
                const name = names[j];
                if (name.length < 3 || (name.charCodeAt(0) !== 100 && !/^[_xhwpq]/.test(name))) continue;
                for (let k = 0; k < ATTR_MARKS.length; k++) {
                    if (ATTR_MARKS[k][1].test(name)) { attrPrefixes.add(ATTR_MARKS[k][0]); break; }
                }
            }
            if (el.classList.length && el.classList.length < 40) {
                for (let j = 0; j < el.classList.length; j++) {
                    const cls = el.classList[j];
                    for (let k = 0; k < CLASS_MARKS.length; k++) {
                        if (CLASS_MARKS[k][1].test(cls)) { classHints.add(CLASS_MARKS[k][0]); break; }
                    }
                }
            }
        }
    });
    const attr = (prefix) => attrPrefixes.has(prefix);
    const cls = (key) => classHints.has(key);
    const asset = (pattern) => pattern.test(assets);

    // ---- Meta frameworks and site generators ----
    const GENERATORS = [
        [/^astro/i, 'frameworks', 'Astro'], [/^hugo/i, 'frameworks', 'Hugo'], [/^jekyll/i, 'frameworks', 'Jekyll'],
        [/^eleventy/i, 'frameworks', 'Eleventy'], [/^gatsby/i, 'frameworks', 'Gatsby'], [/^docusaurus/i, 'frameworks', 'Docusaurus'],
        [/^vitepress/i, 'frameworks', 'VitePress'], [/^vuepress/i, 'frameworks', 'VuePress'], [/^next\.js/i, 'frameworks', 'Next.js'],
        [/^nuxt/i, 'frameworks', 'Nuxt'], [/^gridsome/i, 'frameworks', 'Gridsome'], [/^hexo/i, 'frameworks', 'Hexo'],
        [/^mkdocs/i, 'frameworks', 'MkDocs'], [/^sphinx/i, 'frameworks', 'Sphinx'], [/^starlight/i, 'frameworks', 'Starlight'],
    ];
    probe(() => {
        if (!generator) return;
        const version = (generator.match(/v?(\d+(?:\.\d+){0,2})/) || [])[1];
        const known = GENERATORS.find(([pattern]) => pattern.test(generator));
        if (known) add(known[1], known[2], version);
        else add('platform', generator.length > 40 ? generator.slice(0, 40) : generator);
    });

    probe(() => {
        if (has('astro-island, astro-slot, astro-dev-toolbar') || attr('astro') || cls('astro') ||
            asset(/\/_astro\/|\/_image\?href=/) || has('meta[name="astro-view-transitions-enabled"], style[data-astro-dev-id], img[src*="/_astro/"], source[srcset*="/_astro/"]') ||
            Array.from(document.querySelectorAll('style')).slice(0, 40).some(style => /\[data-astro-cid-|\.astro-[a-z0-9]{6,}|astro-island/.test(style.textContent.slice(0, 20000)))) {
            add('frameworks', 'Astro');
        }
    });
    probe(() => {
        if (w.__NEXT_DATA__ || w.next?.version || w.__next_f || has('#__next, script#__NEXT_DATA__, next-route-announcer') || asset(/\/_next\/static\//)) {
            add('frameworks', 'Next.js', w.next?.version);
        }
    });
    probe(() => {
        if (w.__NUXT__ || w.$nuxt || w.useNuxtApp || has('#__nuxt, #__layout, script#__NUXT_DATA__') || asset(/\/_nuxt\//)) add('frameworks', 'Nuxt');
    });
    probe(() => { if (w.___gatsby || has('#___gatsby') || asset(/\/page-data\/|webpack-runtime-[a-f0-9]+\.js/)) add('frameworks', 'Gatsby'); });
    probe(() => { if (w.__remixContext || w.__remixManifest || w.__reactRouterContext) add('frameworks', w.__reactRouterContext ? 'React Router' : 'Remix'); });
    probe(() => { if (attr('sveltekit') || w.__sveltekit || asset(/\/_app\/immutable\//)) add('frameworks', 'SvelteKit'); });
    probe(() => { if (attr('qwik') || has('[q\\:container]')) add('frameworks', 'Qwik'); });
    probe(() => { if (has('#__docusaurus')) add('frameworks', 'Docusaurus'); });
    probe(() => { if (has('#VPContent, .VPNav, .VPDoc')) add('frameworks', 'VitePress'); });
    probe(() => { if (w.__ANGULAR_UNIVERSAL__ || has('[ng-server-context]')) add('frameworks', 'Angular SSR'); });
    probe(() => { if (w.Webflow || cls('webflow') || attr('webflow') || has('html[data-wf-site]')) add('platform', 'Webflow'); });
    probe(() => { if (attr('framer') || cls('framer') || has('#__framer-badge-container') || asset(/framerusercontent\.com/)) add('platform', 'Framer'); });

    // ---- UI frameworks ----
    probe(() => {
        const reactVersion = w.React?.version;
        let found = !!w.React || attr('react-legacy');
        const hook = w.__REACT_DEVTOOLS_GLOBAL_HOOK__;
        if (!found && hook?.renderers?.size > 0) found = true;
        if (!found) {
            // React keeps its fiber on the DOM nodes it renders.
            const candidates = [document.body, ...Array.from(document.querySelectorAll('body > *, #root, #app, #__next, main, [id*="root" i]')).slice(0, 60)];
            found = candidates.some(el => el && Object.keys(el).some(key =>
                key.startsWith('__reactContainer$') || key.startsWith('__reactFiber$') || key.startsWith('_reactRootContainer') || key.startsWith('__reactProps$')));
        }
        let version = reactVersion;
        if (!version && hook?.renderers?.size > 0) {
            hook.renderers.forEach(renderer => { version = version || renderer.version; });
        }
        if (found) add('frameworks', 'React', version);
    });
    probe(() => {
        const preact = w.preact || w.__PREACT_DEVTOOLS__;
        const nodes = [document.body, ...Array.from(document.querySelectorAll('body > *')).slice(0, 30)];
        if (preact || nodes.some(el => el && ('__k' in el || '_children' in el && '__P' in el))) add('frameworks', 'Preact');
    });
    probe(() => {
        const version = w.Vue?.version || w.__VUE__?.version;
        const app = document.querySelector('[data-v-app]') || Array.from(document.querySelectorAll('#app, #__nuxt, body > div')).find(el => el.__vue_app__ || el.__vue__);
        if (w.Vue || w.__VUE__ || attr('vue') || attr('vue-ssr') || app) {
            add('frameworks', 'Vue', version || app?.__vue_app__?.version);
        }
    });
    probe(() => {
        const versionEl = document.querySelector('[ng-version]');
        if (versionEl || attr('angular') || w.ng?.getComponent || w.getAllAngularRootElements) {
            add('frameworks', 'Angular', versionEl?.getAttribute('ng-version'));
        } else if (w.angular?.version?.full) {
            add('frameworks', 'AngularJS', w.angular.version.full);
        }
    });
    probe(() => { if (w.__svelte || attr('svelte') || cls('svelte')) add('frameworks', 'Svelte'); });
    probe(() => { if (w._$HY || attr('solid')) add('frameworks', 'Solid'); });
    probe(() => { if (w.Alpine || attr('alpine')) add('frameworks', 'Alpine.js', w.Alpine?.version); });
    probe(() => { if (w.htmx || attr('htmx')) add('frameworks', 'htmx', w.htmx?.version); });
    probe(() => { if (w.Livewire || attr('livewire')) add('frameworks', 'Livewire'); });
    probe(() => { if (attr('phoenix') || w.liveSocket) add('frameworks', 'Phoenix LiveView'); });
    probe(() => { if (w.Turbo || attr('turbo')) add('frameworks', 'Hotwire Turbo'); });
    probe(() => { if (w.Stimulus || (attr('stimulus') && has('[data-action]'))) add('frameworks', 'Stimulus'); });
    probe(() => { if (w.Ember || w.Em) add('frameworks', 'Ember', w.Ember?.VERSION); });
    probe(() => { if (w.Backbone) add('frameworks', 'Backbone', w.Backbone.VERSION); });
    probe(() => { if (w.litElementVersions || w.litHtmlVersions || w.reactiveElementVersions) add('frameworks', 'Lit', w.litElementVersions?.[0]); });
    probe(() => { if (w.Stencil || has('html.hydrated')) add('frameworks', 'Stencil'); });
    probe(() => { if (has('[data-page]#app') || w.Inertia) add('frameworks', 'Inertia.js'); });
    probe(() => { if (asset(/\/@vite\/client|\/assets\/[\w.-]+-[A-Za-z0-9_-]{8}\.(?:js|css)/) || has('script[type="module"][src*="/@vite"]')) add('libraries', 'Vite'); });
    probe(() => { if (w.webpackChunk || Object.keys(w).some(key => key.startsWith('webpackChunk') || key.startsWith('webpackJsonp'))) add('libraries', 'webpack'); });

    // A meta framework implies the library it is built on, even when the page
    // ships no client-side copy of it to inspect.
    const implies = [['Next.js', 'React'], ['Gatsby', 'React'], ['Remix', 'React'], ['Docusaurus', 'React'],
        ['Nuxt', 'Vue'], ['VitePress', 'Vue'], ['SvelteKit', 'Svelte'], ['Angular SSR', 'Angular']];
    implies.forEach(([meta, base]) => {
        if (data.frameworks.some(item => item === meta || item.startsWith(`${meta} `))) add('frameworks', base);
    });

    // ---- UI and CSS ----
    probe(() => {
        const twVars = ['--tw-ring-offset-width', '--tw-border-style', '--tw-shadow', '--tw-ring-inset', '--tw-translate-x', '--tw-border-spacing-x'];
        if (twVars.some(cssVar) || asset(/tailwind/i) || has('script[src*="cdn.tailwindcss.com"]')) add('ui', 'Tailwind CSS');
    });
    probe(() => {
        const version = w.bootstrap?.Tooltip?.VERSION || w.jQuery?.fn?.tooltip?.Constructor?.VERSION;
        if (w.bootstrap || cssVar('--bs-body-font-family') || cssVar('--bs-primary') || attr('bootstrap') || asset(/bootstrap(?:\.bundle)?(?:\.min)?\.(?:js|css)/i)) {
            add('ui', 'Bootstrap', version);
        }
    });
    probe(() => { if (cssVar('--bulma-family-primary') || asset(/bulma(?:\.min)?\.css/i)) add('ui', 'Bulma'); });
    probe(() => { if (cls('mui')) add('ui', 'MUI'); });
    probe(() => { if (cls('antd')) add('ui', 'Ant Design'); });
    probe(() => { if (cls('chakra') || cssVar('--chakra-colors-transparent') || cssVar('--chakra-fonts-body')) add('ui', 'Chakra UI'); });
    probe(() => { if (cls('mantine') || cssVar('--mantine-color-white')) add('ui', 'Mantine'); });
    probe(() => { if (attr('radix') || has('[data-radix-popper-content-wrapper], [data-radix-collection-item]')) add('ui', 'Radix UI'); });
    probe(() => { if (attr('headlessui')) add('ui', 'Headless UI'); });
    probe(() => { if (cls('vuetify') || w.Vuetify) add('ui', 'Vuetify');
    probe(() => { if (cls('quasar') && (w.Vue || w.Quasar) || w.Quasar) add('ui', 'Quasar'); }); });
    probe(() => { if (cls('element') && w.Vue || w.ElementPlus) add('ui', 'Element Plus'); });
    probe(() => { if (w.UIkit || cls('uikit')) add('ui', 'UIkit', w.UIkit?.version); });
    probe(() => { if (w.Foundation) add('ui', 'Foundation', w.Foundation.version); });
    probe(() => { if (cssVar('--pico-font-family') || asset(/pico(?:\.min)?\.css/i)) add('ui', 'Pico CSS'); });
    probe(() => { if (has('style[data-styled], style[data-styled-components]') || cls('styled')) add('ui', 'styled-components'); });
    probe(() => { if (has('style[data-emotion]') || cls('emotion')) add('ui', 'Emotion'); });
    probe(() => { if (cls('styledjsx') || has('style[id^="__jsx-"]')) add('ui', 'styled-jsx'); });
    probe(() => { if (has('.fa, .fas, .far, .fab, .fa-solid, .fa-brands, [class*="fa-"]') && (asset(/font-?awesome|fontawesome/i) || has('.svg-inline--fa'))) add('ui', 'Font Awesome'); });
    probe(() => { if (has('svg.lucide, [data-lucide]')) add('ui', 'Lucide'); });
    probe(() => { if (has('.material-icons, .material-symbols-outlined, .material-symbols-rounded')) add('ui', 'Material Icons'); });
    probe(() => { if (has('iconify-icon, .iconify')) add('ui', 'Iconify'); });

    // ---- Libraries ----
    probe(() => {
        const version = w.jQuery?.fn?.jquery || w.$?.fn?.jquery;
        if (version || w.jQuery) add('libraries', 'jQuery', version);
    });
    probe(() => { if (w._?.VERSION && w._.chunk) add('libraries', 'Lodash', w._.VERSION); else if (w._?.VERSION) add('libraries', 'Underscore', w._.VERSION); });
    probe(() => { if (w.gsap || w.TweenMax || w.TweenLite) add('libraries', 'GSAP', w.gsap?.version); });
    probe(() => { if (w.ScrollTrigger) add('libraries', 'GSAP ScrollTrigger'); });
    probe(() => { if (w.THREE || w.__THREE__) add('libraries', 'Three.js', w.THREE?.REVISION ? `r${w.THREE.REVISION}` : w.__THREE__); });
    probe(() => { if (w.d3?.version) add('libraries', 'D3', w.d3.version); });
    probe(() => { if (w.Chart?.version || w.Chart?.defaults) add('libraries', 'Chart.js', w.Chart.version); });
    probe(() => { if (w.echarts) add('libraries', 'ECharts', w.echarts.version); });
    probe(() => { if (w.Highcharts) add('libraries', 'Highcharts', w.Highcharts.version); });
    probe(() => { if (w.ApexCharts) add('libraries', 'ApexCharts'); });
    probe(() => { if (w.Swiper || cls('swiper') || attr('swiper') || has('swiper-container')) add('libraries', 'Swiper'); });
    probe(() => { if (w.Splide || cls('splide')) add('libraries', 'Splide'); });
    probe(() => { if (cls('slick') || w.jQuery?.fn?.slick) add('libraries', 'Slick'); });
    probe(() => { if (w.Flickity || has('.flickity-enabled')) add('libraries', 'Flickity'); });
    probe(() => { if (w.EmblaCarousel || has('.embla, [class*="embla__"]')) add('libraries', 'Embla Carousel'); });
    probe(() => { if (w.Lenis || w.lenis || has('html.lenis, .lenis')) add('libraries', 'Lenis'); });
    probe(() => { if (w.LocomotiveScroll || has('[data-scroll-container]')) add('libraries', 'Locomotive Scroll'); });
    probe(() => { if (w.AOS || attr('aos')) add('libraries', 'AOS'); });
    probe(() => { if (w.anime?.version || w.anime?.timeline) add('libraries', 'Anime.js', w.anime.version); });
    probe(() => { if (w.lottie || w.bodymovin || has('lottie-player, dotlottie-player, dotlottie-wc')) add('libraries', 'Lottie'); });
    probe(() => { if (w.barba) add('libraries', 'Barba.js', w.barba.version); });
    probe(() => { if (w.swup) add('libraries', 'Swup'); });
    probe(() => { if (w.moment?.version) add('libraries', 'Moment.js', w.moment.version); });
    probe(() => { if (w.dayjs) add('libraries', 'Day.js', w.dayjs.version); });
    probe(() => { if (w.axios) add('libraries', 'Axios', w.axios.VERSION); });
    probe(() => { if (w.io?.Socket || w.io?.Manager) add('libraries', 'Socket.IO'); });
    probe(() => { if (w.Hammer) add('libraries', 'Hammer.js', w.Hammer.VERSION); });
    probe(() => { if (w.Fancybox || w.jQuery?.fancybox) add('libraries', 'Fancybox'); });
    probe(() => { if (w.PhotoSwipe || has('.pswp')) add('libraries', 'PhotoSwipe'); });
    probe(() => { if (w.GLightbox || has('.glightbox')) add('libraries', 'GLightbox'); });
    probe(() => { if (w.L?.version && w.L.map) add('libraries', 'Leaflet', w.L.version); });
    probe(() => { if (w.mapboxgl) add('libraries', 'Mapbox GL', w.mapboxgl.version); });
    probe(() => { if (w.maplibregl) add('libraries', 'MapLibre GL'); });
    probe(() => { if (w.google?.maps) add('libraries', 'Google Maps', w.google.maps.version); });
    probe(() => { if (w.Prism) add('libraries', 'Prism'); });
    probe(() => { if (w.hljs) add('libraries', 'highlight.js', w.hljs.versionString); });
    probe(() => { if (has('pre.shiki, pre.astro-code')) add('libraries', 'Shiki'); });
    probe(() => { if (w.MathJax) add('libraries', 'MathJax', w.MathJax.version); });
    probe(() => { if (has('.katex')) add('libraries', 'KaTeX'); });
    probe(() => { if (w.Stripe) add('libraries', 'Stripe.js'); });
    probe(() => { if (own(w.paypal) && w.paypal.Buttons) add('libraries', 'PayPal SDK'); });
    probe(() => { if (w.grecaptcha) add('libraries', 'reCAPTCHA'); });
    probe(() => { if (w.hcaptcha) add('libraries', 'hCaptcha'); });
    probe(() => { if (w.turnstile || has('.cf-turnstile')) add('libraries', 'Cloudflare Turnstile'); });
    probe(() => { if (w.workbox || asset(/workbox-/)) add('libraries', 'Workbox'); });
    probe(() => { if (w.Sentry || w.__SENTRY__) add('libraries', 'Sentry', w.Sentry?.SDK_VERSION); });
    probe(() => { if (w.pagefind || has('.pagefind-ui, [data-pagefind-body]')) add('libraries', 'Pagefind'); });
    probe(() => { if (w.docsearch || has('.DocSearch')) add('libraries', 'Algolia DocSearch'); });
    probe(() => { if (w.algoliasearch) add('libraries', 'Algolia'); });
    probe(() => { if (w.Shopify?.shop || w.ShopifyAnalytics) add('platform', 'Shopify'); });

    // ---- Platforms (only the unmistakable ones) ----
    probe(() => { if ((own(w.wp) && typeof w.wp === 'object') || asset(/\/wp-(?:content|includes)\//) || cls('wpblock')) add('platform', 'WordPress'); });
    probe(() => { if (cls('elementor') || attr('elementor')) add('platform', 'Elementor'); });
    probe(() => { if (w.Drupal || w.drupalSettings) add('platform', 'Drupal'); });
    probe(() => { if (w.Static?.SQUARESPACE_CONTEXT) add('platform', 'Squarespace'); });
    probe(() => { if (w.wixBiSession || w.wixPerformanceMeasurements || asset(/static\.wixstatic\.com|parastorage\.com/)) add('platform', 'Wix'); });
    probe(() => { if (has('meta[name="generator"][content^="Ghost" i]')) add('platform', 'Ghost'); });
    probe(() => { if (w.PrestaShop || w.prestashop) add('platform', 'PrestaShop'); });
    probe(() => { if (w.Mage || has('script[type="text/x-magento-init"]')) add('platform', 'Magento'); });
    probe(() => { if (w.hsVars || asset(/\.hs-scripts\.com|hubspot\.com\/hs\//)) add('platform', 'HubSpot CMS'); });

    // ---- Analytics, tag managers and marketing tools ----
    probe(() => { if (w.google_tag_manager || asset(/googletagmanager\.com\/gtm\.js/)) add('analytics', 'Google Tag Manager'); });
    probe(() => { if (w.ga || w.GoogleAnalyticsObject || asset(/google-analytics\.com\/|googletagmanager\.com\/gtag\/js|\/g\/collect\?/)) add('analytics', 'Google Analytics'); });
    probe(() => { if (w.plausible || asset(/plausible\.io\/js|\/js\/plausible/)) add('analytics', 'Plausible'); });
    probe(() => { if (w.fathom || asset(/usefathom\.com/)) add('analytics', 'Fathom'); });
    probe(() => { if (w.umami || asset(/umami/i)) add('analytics', 'Umami'); });
    probe(() => { if (w._paq || w.Matomo || w.Piwik) add('analytics', 'Matomo'); });
    probe(() => { if (w.posthog) add('analytics', 'PostHog'); });
    probe(() => { if (w.mixpanel) add('analytics', 'Mixpanel'); });
    probe(() => { if (w.amplitude) add('analytics', 'Amplitude'); });
    probe(() => { if (w.analytics?.track && (w.analytics.initialize || w.analytics.SNIPPET_VERSION)) add('analytics', 'Segment'); });
    probe(() => { if (w.clarity || asset(/clarity\.ms/)) add('analytics', 'Microsoft Clarity'); });
    probe(() => { if (w.hj || w._hjSettings || asset(/hotjar/)) add('analytics', 'Hotjar'); });
    probe(() => { if (w.fbq || asset(/connect\.facebook\.net/)) add('analytics', 'Meta Pixel'); });
    probe(() => { if (w._linkedin_partner_id || w.lintrk) add('analytics', 'LinkedIn Insight'); });
    probe(() => { if (w.ttq) add('analytics', 'TikTok Pixel'); });
    probe(() => { if (w.twq) add('analytics', 'X Pixel'); });
    probe(() => { if (w.pintrk) add('analytics', 'Pinterest Tag'); });
    probe(() => { if (w._hsq || asset(/js\.hs-analytics\.net|js\.hs-scripts\.com/)) add('analytics', 'HubSpot'); });
    probe(() => { if (w.Intercom) add('analytics', 'Intercom'); });
    probe(() => { if (w.$crisp || w.CRISP_WEBSITE_ID) add('analytics', 'Crisp'); });
    probe(() => { if (w.Tawk_API) add('analytics', 'Tawk.to'); });
    probe(() => { if (w.zE || w.zESettings) add('analytics', 'Zendesk'); });
    probe(() => { if (asset(/static\.cloudflareinsights\.com/)) add('analytics', 'Cloudflare Web Analytics'); });
    probe(() => { if (Array.isArray(w.vaq) || asset(/\/_vercel\/insights/)) add('analytics', 'Vercel Analytics'); });
    probe(() => { if (asset(/\/_vercel\/speed-insights/) || Array.isArray(w.siq)) add('analytics', 'Vercel Speed Insights'); });
    probe(() => { if (asset(/analytics\.ahrefs\.com/)) add('analytics', 'Ahrefs Analytics'); });
    probe(() => { if (w.Cookiebot || asset(/consent\.cookiebot\.com/)) add('analytics', 'Cookiebot'); });
    probe(() => { if (w.OneTrust || w.OptanonWrapper) add('analytics', 'OneTrust'); });
    probe(() => { if (w.CookieConsent || w.cookieconsent) add('analytics', 'Cookie Consent'); });
    probe(() => { if (w.klaro) add('analytics', 'Klaro'); });
    probe(() => { if (w.adsbygoogle || asset(/pagead2\.googlesyndication\.com/)) add('analytics', 'Google AdSense'); });
    probe(() => { if (w.googletag?.pubads || asset(/securepubads\.g\.doubleclick\.net/)) add('analytics', 'Google Ad Manager'); });
    probe(() => { if (w.optimizely) add('analytics', 'Optimizely'); });
    probe(() => { if (w.dataLayer && !data.analytics.length) add('analytics', 'dataLayer (tag manager)'); });

    // ---- Fonts: the families actually loaded, then where they come from ----
    probe(() => {
        const generic = /^(serif|sans-serif|monospace|system-ui|cursive|fantasy|ui-[a-z-]+)$/i;
        const families = new Set();
        document.fonts.forEach(face => {
            if (face.status !== 'loaded') return;
            const family = face.family.replace(/["']/g, '').trim();
            // Skip icon fonts and hashed fallback faces generated by build tools.
            if (!family || generic.test(family) || /fallback|icon|awesome|symbols|swiper|__/i.test(family)) return;
            families.add(family.replace(/[-_ ]?(Variable|VF)$/i, ''));
        });
        // Nothing loaded through @font-face: report what the text is actually set in.
        if (families.size === 0) {
            const system = /^(-apple-system|blinkmacsystemfont|segoe ui.*|apple color emoji|noto color emoji|inherit|initial)$/i;
            [document.body, document.querySelector('h1, h2')].forEach(el => {
                if (!el) return;
                const first = getComputedStyle(el).fontFamily.split(',')[0].replace(/["']/g, '').trim();
                if (first && !generic.test(first) && !system.test(first)) families.add(first);
            });
        }
        Array.from(families).slice(0, 8).forEach(family => add('fonts', family));
    });
    probe(() => { if (asset(/fonts\.googleapis\.com|fonts\.gstatic\.com/)) add('fonts', 'Google Fonts (hosted)'); });
    probe(() => { if (asset(/use\.typekit\.net/)) add('fonts', 'Adobe Fonts'); });
    probe(() => { if (asset(/fonts\.bunny\.net/)) add('fonts', 'Bunny Fonts'); });
    probe(() => { if (asset(/api\.fontshare\.com/)) add('fonts', 'Fontshare'); });

    return data;
}
