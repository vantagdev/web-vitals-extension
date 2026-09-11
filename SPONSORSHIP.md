# Sponsorship Program — Web Vitals Extension

Internal reference doc: pricing, payment channel, and outreach copy for company sponsorships. Kept versioned alongside the project so the offer stays consistent across every conversation.

---

## Why this works

- **4,000+ active users** as of v3.0 — developers, SEO professionals, and sysadmins auditing real websites, not a passive install base.
- Every analysis view (Web Vitals, SEO, Server/DNS, Tech Stack, A11y) is exactly the audience that evaluates hosting, monitoring, SEO, and dev-tooling products.
- Apache 2.0, no ads, no tracking — sponsorship funds are the only monetization, which is itself a credibility point to lead with.

## Payment channel

**Primary: GitHub Sponsors** (`github.com/sponsors/vantagdev`)
- Native to the repo — a sponsor button shows up right where companies are already looking (the source code).
- No platform fee to the maintainer (GitHub covers processing costs for open source).
- Supports recurring monthly/yearly sponsorship for individuals, and **"Sponsor via invoice"** for companies wanting to pay $1,000+/year against a PO — covers the Lead tier below without extra tooling.

**Backup: Open Collective**
- Use only if a prospect specifically needs a formal invoice/receipt below the $1,000 GitHub threshold, or wants public visibility into how funds are spent (some companies require this for approval). Don't set this up preemptively — only if a real sponsor asks for it.

Action item: create the GitHub Sponsors profile for the `vantagdev` org before sending any outreach — the email below links to it.

## Tiers

| Tier | Price | What they get |
|---|---|---|
| **Community Supporter** | $30/mo or $300/yr | Name + link in this repo's README Sponsors section, and on the vantag.dev sponsors page. |
| **Growth Partner** | $100/mo or $1,000/yr | Everything above, plus: **logo** (not just text) in the README, logo in the extension's **Options page footer** (surface seen by active users, not just repo visitors), and a mention in the release notes for the next version shipped. |
| **Lead Sponsor** | $300/mo or $3,000/yr | Everything above, plus: a dedicated sponsored line in the next LinkedIn/X launch post, and early visibility into the public roadmap to suggest (not dictate) priorities. |
| **Feature Sponsorship** | Custom, one-time | A company funds a specific feature or integration (new diagnostic tab, CI hardening, a security audit). Scope and credit agreed per case in the corresponding release notes. |

These are a starting proposal, not fixed — adjust before the first deal closes if a prospect's budget or ask doesn't fit cleanly, but don't improvise different terms per sponsor afterward: whatever changes, update this file so the next email matches what earlier sponsors were already promised.

## README snippet to add once a sponsor signs

```markdown
## Sponsors

<!-- Community Supporter -->
- [Company Name](https://company.com)

<!-- Growth Partner / Lead Sponsor -->
<a href="https://company.com"><img src="path/to/logo.png" height="40" alt="Company Name"></a>
```

Add this as its own `## Sponsors` section in `README.md`, right after "Overview" — high enough to be seen, not so high it competes with the product pitch.

## Outreach email

Subject: **Partner with Web Vitals — an open-source tool used by 4,000+ developers**

---

Hi [Name],

I'm Jose Manuel, maintainer of [Web Vitals](https://github.com/vantagdev/web-vitals-extension), an open-source Chrome extension that gives developers, SEO professionals, and sysadmins instant Core Web Vitals, SEO, accessibility, DNS/server, and tech-stack analysis for any website — all in one popup.

The project just shipped v3.0 and has crossed **4,000+ active users**, with no ads, no tracking, and no paywall — it's Apache 2.0 licensed and free.

I'm reaching out because [Company Name]'s audience overlaps closely with ours: our users are exactly the people who evaluate hosting, monitoring, SEO, and dev-tooling products. Here's how sponsorship works:

**Community Supporter — $30/mo ($300/yr)**
Name + link in the README Sponsors section and on vantag.dev.

**Growth Partner — $100/mo ($1,000/yr)**
Everything above, plus your logo in the README, your logo inside the extension itself (Options page footer — seen by every active user, not just repo visitors), and a mention in the release notes for the next version.

**Lead Sponsor — $300/mo ($3,000/yr)**
Everything above, plus a dedicated mention in our next LinkedIn/X launch post, and early visibility into the roadmap to suggest priorities.

If you'd rather fund something specific — a new feature, a security audit, CI infrastructure — I'm happy to scope that separately with credit in the release it ships in.

You can sponsor directly through GitHub Sponsors: [github.com/sponsors/vantagdev] (companies can also pay via invoice for yearly commitments).

Repo: https://github.com/vantagdev/web-vitals-extension
Website: https://vantag.dev

Happy to jump on a 15-minute call if useful, or just continue over email.

Thanks for considering it,
Jose Manuel
vantag.dev

---

## Open items before sending

1. Create the `github.com/sponsors/vantagdev` profile — the email links to it and it doesn't exist yet.
2. Chrome Web Store link still not wired into any of the outreach or the LinkedIn post — add it to this doc once you have it.
3. Build a short prospect list (companies whose product target overlaps: hosting, CDN, SEO SaaS, monitoring/APM) before sending — this template works, but it's not a cold-blast list-of-1000 pitch.
