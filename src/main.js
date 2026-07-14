import { Actor, log } from 'apify';
import { gotScraping } from 'got-scraping';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import TurndownService from 'turndown';

await Actor.init();

const input = (await Actor.getInput()) ?? {};

// Accept `urls` (array of strings or {url} objects) or a single `url`.
let urls = input.urls ?? (input.url ? [input.url] : []);
urls = urls
    .map((u) => (typeof u === 'string' ? u : u?.url))
    .filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u));

if (urls.length === 0) {
    throw new Error('No valid URLs provided. Pass `urls` (array) or `url` (string), each starting with http(s)://');
}

const maxItems = Number.isInteger(input.maxItems) && input.maxItems > 0 ? input.maxItems : urls.length;
const useProxy = input.proxy !== false; // default on
const proxyConfiguration = useProxy ? await Actor.createProxyConfiguration() : undefined;

const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
// Drop non-content noise from the Markdown output.
turndown.remove(['script', 'style', 'noscript', 'iframe']);

const targets = urls.slice(0, maxItems);
let converted = 0;
let failed = 0;

for (const url of targets) {
    try {
        const response = await gotScraping({
            url,
            proxyUrl: proxyConfiguration ? await proxyConfiguration.newUrl() : undefined,
            timeout: { request: 45000 },
            retry: { limit: 2 },
            headers: { 'accept-language': 'en-US,en;q=0.9' },
        });

        const dom = new JSDOM(response.body, { url });
        const reader = new Readability(dom.window.document);
        const article = reader.parse();

        if (!article || !article.content) throw new Error('no readable main content found');

        const markdown = turndown.turndown(article.content).trim();
        if (!markdown) throw new Error('empty markdown after conversion');

        // Charge-on-success: only successfully converted pages are pushed (and billed).
        await Actor.pushData({
            url,
            title: article.title || dom.window.document.title || null,
            byline: article.byline || null,
            excerpt: article.excerpt || null,
            lang: article.lang || null,
            wordCount: markdown.split(/\s+/).filter(Boolean).length,
            markdown,
            scrapedAt: new Date().toISOString(),
        });

        converted++;
        log.info(`OK  ${url}  (${markdown.length} chars)`);
    } catch (err) {
        // Failed / blocked pages are NOT pushed -> not charged (charge-on-success).
        failed++;
        log.warning(`SKIP (not charged)  ${url}  — ${err.message}`);
    }
}

log.info(`Done: ${converted} converted, ${failed} skipped (of ${targets.length}).`);
await Actor.exit();
