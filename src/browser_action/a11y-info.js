/*
 Accessibility Information Module
 Detects common accessibility issues on the current page
*/

// Shown next to the result so the score is never read as a WCAG verdict.
const CHECKS_NOTE = 'Automated DOM checks only. Colour contrast and keyboard behaviour are not tested.';

export class A11yInfo {
    static async load() {
        try {
            // Get active tab to extract a11y information
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

            if (!tab?.id) {
                throw new Error('Unable to access current tab');
            }

            // Execute script in the page to extract DOM-based a11y data
            const results = await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                func: extractA11yData,
            });

            const a11yData = results?.[0]?.result;
            if (!a11yData) {
                throw new Error('Unable to extract accessibility data');
            }

            a11yData.checksNote = CHECKS_NOTE;
            a11yData.error = null;
            a11yData.fixSuggestions = generateA11yFixSuggestions(a11yData.issues, a11yData.stats);
            return a11yData;

        } catch (error) {
            // Expected on chrome://, the Web Store and PDF viewers, where
            // extensions cannot inject scripts: not worth an error-level log.
            console.warn('A11y Info unavailable:', error);
            // A null score means "not measured"; 0 would read as a terrible page.
            return {
                score: null,
                error: 'This page cannot be analysed. Browser pages, the Chrome Web Store and PDF viewers do not allow extensions to read their content.',
                complianceLevel: 'Not available',
                checksNote: CHECKS_NOTE,
                issues: [],
                goodPractices: [],
                fixSuggestions: [],
                stats: {
                    images: 0,
                    links: 0,
                    buttons: 0,
                    inputs: 0,
                    headings: 0
                }
            };
        }
    }
}

// Runs inside the page via chrome.scripting.executeScript, so it must be
// fully self-contained: no references to anything outside this function.
function extractA11yData() {
    const issues = [];
    const goodPractices = [];
    const stats = {
        images: 0,
        links: 0,
        buttons: 0,
        inputs: 0,
        headings: 0
    };

    const clean = value => (value || '').replace(/\s+/g, ' ').trim();

    const labelledByText = el => clean(
        (el.getAttribute('aria-labelledby') || '')
            .split(/\s+/)
            .filter(Boolean)
            .map(id => document.getElementById(id)?.textContent || '')
            .join(' ')
    );

    // Simplified accessible-name computation for links and buttons: enough
    // to recognise icon-only controls that are named through attributes or
    // through their image/SVG content, which plain innerText misses.
    const accessibleName = el => {
        const direct = labelledByText(el) || clean(el.getAttribute('aria-label')) || clean(el.innerText);
        if (direct) return direct;

        // Name from content: labelled descendants, <img alt>, <svg><title>.
        const named = el.querySelectorAll('img[alt], input[type="image"][alt], [aria-label], [aria-labelledby], svg');
        for (const child of named) {
            if (child.closest('[aria-hidden="true"]')) continue;
            const childName =
                labelledByText(child) ||
                clean(child.getAttribute('aria-label')) ||
                clean(child.getAttribute('alt')) ||
                (child.tagName.toLowerCase() === 'svg'
                    ? clean(child.querySelector('title')?.textContent)
                    : '');
            if (childName) return childName;
        }

        // title is the last-resort name source, but it does count.
        return clean(el.getAttribute('title'));
    };

    // Penalty grows with the share of affected elements, so one unlabeled
    // icon among 200 links costs far less than a page where most are broken.
    const scaledPenalty = (affected, total, min, max) => {
        const share = total > 0 ? Math.min(1, affected / total) : 1;
        return Math.round(min + (max - min) * share);
    };

    // `id` is a stable key for matching issues without parsing their text.
    const addIssue = (id, category, severity, text, penalty, count = null, total = null) => {
        issues.push({ id, category, text, severity, count, total, penalty });
    };

    const plural = (n, one, many) => (n === 1 ? one : many);

    // --- Images ---
    const images = document.querySelectorAll('img');
    stats.images = images.length;
    let imagesWithoutAlt = 0;

    images.forEach(img => {
        // alt="" and role="presentation"/"none" mark decorative images; an
        // ARIA label or a hidden image does not need alt either.
        const role = img.getAttribute('role');
        const exempt =
            img.hasAttribute('alt') ||
            role === 'presentation' ||
            role === 'none' ||
            clean(img.getAttribute('aria-label')) ||
            labelledByText(img) ||
            img.closest('[aria-hidden="true"]');
        if (!exempt) {
            imagesWithoutAlt++;
        }
    });

    if (imagesWithoutAlt > 0) {
        addIssue('images-alt', 'Images', 'critical',
            `${imagesWithoutAlt} ${plural(imagesWithoutAlt, 'image', 'images')} missing alt text`,
            scaledPenalty(imagesWithoutAlt, stats.images, 4, 15), imagesWithoutAlt, stats.images);
    } else if (stats.images > 0) {
        goodPractices.push('All images have alt text');
    }

    // --- Links ---
    // <a> without href is a placeholder/anchor, not a link exposed to users.
    const links = document.querySelectorAll('a[href]');
    stats.links = links.length;
    let emptyLinks = 0;
    let genericLinks = 0;
    const genericTerms = ['click here', 'read more', 'more', 'here', 'link'];

    links.forEach(link => {
        const name = accessibleName(link);

        if (!name) {
            emptyLinks++;
        } else if (genericTerms.includes(name.toLowerCase())) {
            // The computed name already prefers aria-label/labelledby, so a
            // generic visible text with a descriptive label is not flagged.
            genericLinks++;
        }
    });

    if (emptyLinks > 0) {
        addIssue('links-empty', 'Links', 'critical',
            `${emptyLinks} ${plural(emptyLinks, 'link is', 'links are')} empty (no text or label)`,
            scaledPenalty(emptyLinks, stats.links, 4, 15), emptyLinks, stats.links);
    }

    if (genericLinks > 0) {
        addIssue('links-generic', 'Links', 'warning',
            `${genericLinks} ${plural(genericLinks, 'link uses', 'links use')} generic text ("click here")`,
            scaledPenalty(genericLinks, stats.links, 2, 8), genericLinks, stats.links);
    }

    if (stats.links > 0 && emptyLinks === 0 && genericLinks === 0) {
        goodPractices.push('All links have descriptive names');
    }

    // --- Buttons ---
    const buttons = document.querySelectorAll('button');
    stats.buttons = buttons.length;
    let emptyButtons = 0;

    buttons.forEach(btn => {
        if (!accessibleName(btn)) {
            emptyButtons++;
        }
    });

    if (emptyButtons > 0) {
        addIssue('buttons-empty', 'Buttons', 'critical',
            `${emptyButtons} ${plural(emptyButtons, 'button is', 'buttons are')} empty (no text or label)`,
            scaledPenalty(emptyButtons, stats.buttons, 4, 15), emptyButtons, stats.buttons);
    } else if (stats.buttons > 0) {
        goodPractices.push('All buttons have accessible names');
    }

    // --- Forms ---
    const inputs = document.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="button"]), select, textarea');
    stats.inputs = inputs.length;
    let missingLabels = 0;

    inputs.forEach(input => {
        const id = input.id;
        const cssId = id ? id.replace(/"/g, '\\"') : id;
        const hasLabel =
            (cssId && document.querySelector(`label[for="${cssId}"]`)) ||
            input.closest('label') ||
            input.getAttribute('aria-label') ||
            input.getAttribute('aria-labelledby') ||
            input.getAttribute('title'); // Title is a fallback but not ideal

        if (!hasLabel) {
            missingLabels++;
        }
    });

    if (missingLabels > 0) {
        addIssue('forms-labels', 'Forms', 'critical',
            `${missingLabels} form ${plural(missingLabels, 'input', 'inputs')} missing labels`,
            scaledPenalty(missingLabels, stats.inputs, 4, 15), missingLabels, stats.inputs);
    } else if (stats.inputs > 0) {
        goodPractices.push('All form inputs have labels');
    }

    // --- Headings ---
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    stats.headings = headings.length;

    if (headings.length === 0) {
        addIssue('headings-none', 'Structure', 'warning', 'No headings found on page', 8);
    } else {
        const levels = headings.map(h => parseInt(h.tagName.substring(1)));
        let skippedLevels = 0;

        if (levels[0] !== 1) {
            addIssue('headings-no-h1-first', 'Structure', 'warning', 'Page does not start with H1', 5);
        }

        for (let i = 0; i < levels.length - 1; i++) {
            if (levels[i + 1] > levels[i] + 1) {
                skippedLevels++;
            }
        }

        if (skippedLevels > 0) {
            addIssue('headings-skipped', 'Structure', 'warning',
                `${skippedLevels} skipped heading ${plural(skippedLevels, 'level', 'levels')} (e.g. H2 to H4)`,
                scaledPenalty(skippedLevels, levels.length - 1, 2, 8), skippedLevels, levels.length - 1);
        }
    }

    // --- Landmarks ---
    const landmarks = {
        main: document.querySelector('main') || document.querySelector('[role="main"]'),
        nav: document.querySelector('nav') || document.querySelector('[role="navigation"]'),
        header: document.querySelector('header') || document.querySelector('[role="banner"]'),
        footer: document.querySelector('footer') || document.querySelector('[role="contentinfo"]')
    };

    if (!landmarks.main) {
        addIssue('landmark-main', 'Structure', 'critical', 'Missing <main> landmark', 10);
    } else {
        goodPractices.push('<main> landmark present');
    }

    // --- Focus ---
    // Negative values only remove an element from the tab order; just the
    // positive ones reorder it.
    const badTabindex = Array.from(document.querySelectorAll('[tabindex]'))
        .filter(el => parseInt(el.getAttribute('tabindex'), 10) > 0);
    if (badTabindex.length > 0) {
        // No natural denominator here, so ten offenders count as "all".
        addIssue('focus-tabindex', 'Focus', 'warning',
            `${badTabindex.length} ${plural(badTabindex.length, 'element', 'elements')} with positive tabindex (bad practice)`,
            scaledPenalty(badTabindex.length, 10, 2, 8), badTabindex.length);
    }

    // --- Score Calculation ---
    // Start with 100, deduct each issue's penalty.
    let score = 100;
    issues.forEach(issue => {
        score -= issue.penalty;
    });
    score = Math.max(0, score);

    // Plain-language summary. These checks cannot establish WCAG A/AA/AAA
    // conformance (no contrast, keyboard or screen-reader testing), so the
    // label must never name a conformance level.
    let complianceLevel = 'Serious issues';
    if (issues.length === 0) {
        complianceLevel = 'No issues in automated checks';
    } else if (score >= 90) {
        complianceLevel = 'Minor issues';
    } else if (score >= 70) {
        complianceLevel = 'Needs work';
    }

    return {
        score,
        complianceLevel,
        issues,
        goodPractices,
        stats
    };
}

function generateA11yFixSuggestions(issues, stats) {
    const suggestions = [];
    // Issues are looked up by their stable id: matching on message text made
    // the "empty buttons" issue trigger the "empty links" suggestion.
    const byId = id => issues.find(i => i.id === id);

    // Images without alt
    const imagesIssue = byId('images-alt');
    if (imagesIssue) {
        suggestions.push(`${imagesIssue.count} of ${imagesIssue.total} images are missing alt text. Add alt="" for purely decorative images (icons, backgrounds) and descriptive alt attributes for informative images (charts, product photos, diagrams).`);
    }

    // Empty links
    const emptyLinksIssue = byId('links-empty');
    if (emptyLinksIssue) {
        suggestions.push(`${emptyLinksIssue.count} of ${emptyLinksIssue.total} links have no accessible name. Ensure every link has visible text, an aria-label, or an image with alt text. Empty links are announced only as "link" by screen readers.`);
    }

    // Generic links
    const genericLinksIssue = byId('links-generic');
    if (genericLinksIssue) {
        suggestions.push(`${genericLinksIssue.count} of ${genericLinksIssue.total} links use generic text like "click here" or "read more". Replace with descriptive text such as "Download the 2024 report" or "Read more about accessibility guidelines" so screen reader users understand the destination.`);
    }

    // Empty buttons
    const emptyButtonsIssue = byId('buttons-empty');
    if (emptyButtonsIssue) {
        suggestions.push(`${emptyButtonsIssue.count} of ${emptyButtonsIssue.total} buttons have no accessible name. Add visible text, an aria-label, or aria-labelledby pointing to a descriptive element. Empty buttons are unidentifiable to assistive technology.`);
    }

    // Missing labels
    const missingLabelsIssue = byId('forms-labels');
    if (missingLabelsIssue) {
        suggestions.push(`${missingLabelsIssue.count} of ${missingLabelsIssue.total} form inputs are missing labels. Use an explicit <label for="id">, wrap the input in a <label>, or add an aria-label / aria-labelledby attribute. Unlabeled inputs are impossible for screen reader users to understand.`);
    }

    // Headings structure
    if (byId('headings-none')) {
        suggestions.push('No headings were found. Add an <h1> for the main page title and use <h2>–<h6> to create a logical outline. Headings are the primary navigation method for screen reader users.');
    }

    if (byId('headings-skipped')) {
        suggestions.push('Heading levels are skipped (e.g., jumping from H2 to H4). Maintain a sequential hierarchy: H1 → H2 → H3. Skipped levels confuse screen reader users who rely on headings to navigate.');
    }

    if (byId('headings-no-h1-first')) {
        suggestions.push('The page does not start with an <h1>. Every page should have exactly one H1 that describes the main topic. This is critical for screen reader navigation and SEO.');
    }

    // Landmarks
    if (byId('landmark-main')) {
        suggestions.push('No <main> landmark found. Wrap the primary content in a <main> element or add role="main". Landmarks allow screen reader users to jump directly to the main content.');
    }

    // Focus
    if (byId('focus-tabindex')) {
        suggestions.push('Avoid positive tabindex values (tabindex="1", etc.). They break the natural tab order and make keyboard navigation unpredictable. Use tabindex="0" for custom interactive elements or focus management with JavaScript.');
    }

    // Nothing found: say so without implying the page is fully accessible.
    if (suggestions.length === 0 && stats) {
        suggestions.push('No issues found by the automated checks. These cover markup only, so also test keyboard navigation (Tab, Shift+Tab, Enter, Escape) and colour contrast, and run an axe or Lighthouse audit for deeper analysis.');
    }

    return suggestions;
}
