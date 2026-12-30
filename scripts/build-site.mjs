import { cp, mkdir, rm, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import {generateTeardowns,addSitemapRoutes} from "./lib/teardowns.mjs";
import {siteHeader,siteFooter} from "./lib/site-chrome.mjs";
import {prerenderSeo} from "./lib/seo-prerender.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const destination = resolve(root, "dist");
// Explicit public files only. Never publish the repository root, server source,
// internal runbooks, SQL fixtures, credentials, or future unreviewed files.
const pages = [
  "opportunities-all.html", "nyc-opportunities.html", "grants-opportunities.html", "la-opportunities.html", "delaware-opportunities.html", "montgomery-opportunities.html", "dc-opportunities.html", "webs-opportunities.html", "california-grants-opportunities.html", "canada-opportunities.html", "usac-erate-opportunities.html", "uk-find-a-tender-opportunities.html", "uk-contracts-finder-opportunities.html", "world-bank-opportunities.html", "bid-check.html", "shredder.html", "opportunities.html", "compare-responsive.html", "compare-loopio.html", "compare-qvidian.html", "compare-xait.html", "compare-chatgpt.html", "compare-grantable.html", "compare-granted-ai.html", "compare-grantparty.html", "compare.html", "partners.html", "affiliates.html", "about.html", "ocr.html", "index.html", "auth.html", "contact.html", "rfp-upload.html", "compliance.html",
  "workspace.html", "knowledge.html", "security.html", "privacy.html", "terms.html", "product.html", "samples.html", "demo.html", "product-overview.html", "pricing.html", "share.html", "404.html", "grants.html", "compare-deeprfp.html", "compare-1up.html", "compare-instrumentl.html", "compare-autorfp.html", "compare-pandadoc.html", "compare-proposify.html", "guides.html", "guide-compliance-matrix.html", "guide-bid-no-bid-checklist.html", "guide-how-to-shred-an-rfp.html", "guide-nofo-requirements-checklist.html", "guide-section-l-and-m-explained.html", "guide-ai-grant-writing-funder-rules.html", "usecase-govcon-small-business.html", "usecase-nonprofits.html", "usecase-spanish-grant-writing.html", "consultant.html", "knowledge-base.html", "googleb40d2fbef272897b.html", "robots.txt", "sitemap.xml", "llms.txt", "llms-full.txt", "favicon.ico", "offline.html", "manifest.webmanifest", "sw.js"
];
const assets = [
  "nyc-opportunities.mjs", "grants-opportunities.mjs", "la-opportunities.mjs", "delaware-opportunities.mjs", "montgomery-opportunities.mjs", "dc-opportunities.mjs", "webs-opportunities.mjs", "california-grants-opportunities.mjs", "canada-opportunities.mjs", "usac-erate-opportunities.mjs", "uk-find-a-tender-opportunities.mjs", "uk-contracts-finder-opportunities.mjs", "world-bank-opportunities.mjs", "bid-check.mjs", "teardowns.mjs", "free-tools.css", "free-tools.mjs", "product-film.css", "product-film.mjs", "openai-pixel.mjs", "google-ads.mjs", "rewardful.mjs",
  "local-ocr.mjs", "customer-hub.mjs", "customer-request.mjs", "auth-journey.mjs", "account-usage.mjs", "analytics.mjs", "customer-workspace.mjs", "interactive-demo.mjs", "demo-data.mjs", "workspace.mjs", "workspace.css", "private-rfp-upload.mjs", "rfp-upload.mjs", "rfp-document.mjs", "upload-attempt.mjs", "proposal-status.mjs",
  "docx-validation.mjs", "compliance.mjs", "compliance-model.mjs",
  "compliance-export.mjs", "compliance-handoff.mjs", "compliance.css", "evidence-pack.mjs", "knowledge.mjs", "knowledge.css", "sample-library.mjs", "public-pages.css", "site-chrome.css", "consent-banner.mjs", "readiness-model.mjs", "amendment-model.mjs", "ui-helpers.mjs", "in-page-confirm.mjs", "site-session.mjs", "share.mjs", "pwa-register.mjs"
];
await rm(destination, { recursive: true, force: true });
await mkdir(resolve(destination, "assets"), { recursive: true });
// Minimal PWA/offline (Dec 29, 2026): the manifest and the service-worker
// registration ship on public pages only. Auth, workspace, knowledge,
// compliance, share and upload pages get neither, and the worker itself
// only caches the static offline page (see sw.js) — no account or
// document surface is ever cached or served the offline fallback.
const NON_PUBLIC_PAGES = ['auth.html','workspace.html','knowledge.html','compliance.html','share.html','rfp-upload.html','ocr.html','googleb40d2fbef272897b.html'];
function decorateHTML(html, page) {
  // The offline page is served from the service-worker cache with no
  // network: it must stay fully self-contained, so no header/footer,
  // tracking, analytics or measurement injection touches it.
  if (page === 'offline.html') return html;
  if (/<body\b/i.test(html)) {
    if (!NON_PUBLIC_PAGES.includes(page)) {
      html = html.replace(/<\/head>/i, '<link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="#2563eb"></head>');
      html = html.replace(/<\/body>/i, '<script type="module" src="/assets/pwa-register.mjs"></script></body>');
    }
    // Shared header/footer (single source of truth in scripts/lib/site-chrome.mjs).
    // Pages that keep their own chrome (app, auth, verification file) carry
    // no placeholders and are left untouched.
    const hasChrome = html.includes('<!-- @site-header -->') || html.includes('<!-- @site-footer -->');
    if (html.includes('<!-- @site-header -->')) html = html.replace('<!-- @site-header -->', () => siteHeader(page));
    if (html.includes('<!-- @site-footer -->')) html = html.replace('<!-- @site-footer -->', () => siteFooter(page));
    if (hasChrome) html = html.replace(/<\/head>/i, '<link rel="stylesheet" href="/assets/site-chrome.css"></head>');
    html = html.replace(/<\/head>/i, `<link rel="icon" href="/favicon.ico"><template id="rewardful-tracking"><script>(function(w,r){w._rwq=r;w[r]=w[r]||function(){(w[r].q=w[r].q||[]).push(arguments)}})(window,'rewardful');</script>
<script async src="https://r.wdfl.co/rw.js" data-rewardful="bbbf92"></script></template><script type="module" src="/assets/rewardful.mjs"></script></head>`);
    // OpenAI advertising stays homepage/demo only; Google measurement is
    // injected on every public landing page (see google-ads.mjs) but never
    // on sign-in, account or document-workspace pages.
    if (['index.html','demo.html'].includes(page)) html = html.replace(/<\/body>/i, '<script type="module" src="/assets/openai-pixel.mjs"></script></body>');
    // The public share view carries no Google tag (PR #138): the
    // recipient view is a document page, not a landing page, and the
    // share page must not load measurement code for a recipient who
    // never consented to it.
    if (!['auth.html','workspace.html','knowledge.html','compliance.html','rfp-upload.html','share.html','googleb40d2fbef272897b.html'].includes(page)) html = html.replace(/<\/body>/i, '<script type="module" src="/assets/google-ads.mjs"></script></body>');
    if (process.env.ANALYTICS_ENABLED === 'true') html = html.replace(/<html\b/i, '<html data-usage-analytics="enabled"');
    html = html.replace(/<\/body>/i, '<script type="module" src="/assets/analytics.mjs"></script></body>');
  }
  return html;
}
for (const page of pages) {
  await cp(resolve(root, page), resolve(destination, page));
  if (page.endsWith('.html')) {
    const html = await readFile(resolve(destination, page), 'utf8');
    await writeFile(resolve(destination, page), decorateHTML(html, page));
  }
}
const generatedRoutes = await generateTeardowns(root, destination, decorateHTML,{includeDrafts:process.env.TEARDOWN_REVIEW_PREVIEW==='true'});
// SEO audit Dec 12, 2026: hand-maintained lastmod dates went stale
// (Nov 9-25 despite Dec deploys). Stamp every sitemap entry with the
// build date so crawlers see a fresh, honest freshness signal on
// each production deploy instead of a frozen November date.
const buildDate = new Date().toISOString().slice(0, 10);
// SEO prerender Dec 24, 2026: inject lane/hub snapshots (counts, top
// notices, dateModified schema) into static HTML. Feed failures degrade
// to a static freshness section and never fail the build.
await prerenderSeo(
  (f) => readFile(resolve(destination, f), 'utf8'),
  (f, html) => writeFile(resolve(destination, f), html),
  buildDate,
);
// Sitemap lastmod honesty: opportunity lanes and the hub refresh with
// the feeds at build time, so they carry the build date. Every other
// URL keeps its hand-maintained date from sitemap.xml.
const sitemap = await readFile(resolve(destination, 'sitemap.xml'), 'utf8');
await writeFile(resolve(destination, 'sitemap.xml'), addSitemapRoutes(sitemap, generatedRoutes).replace(
  /(<loc>https:\/\/www\.tendercrestai\.com\/opportunities[^<]*<\/loc><lastmod>)[^<]*(<\/lastmod>)/g,
  `$1${buildDate}$2`));
for (const asset of assets) {
  await cp(resolve(root, "assets", asset), resolve(destination, "assets", asset));
}

await mkdir(resolve(destination,"assets/icons"),{recursive:true});
// PWA icons embedded as base64 (generated Dec 29, 2026) so the repo
// snapshot stays UTF-8; decoded to PNG at build time.
const PWA_ICONS = {"icon-192.png": "iVBORw0KGgoAAAANSUhEUgAAAMAAAADACAIAAADdvvtQAAACbElEQVR42u3d0a2CMACF4do4AivgYjqWk7kCDOGTb5igEaQ93z+CfjmtcuM9jdepSN9WvQQCSAAJIAEkASSABJAAkgASQAJIAEkACSABJIAkgASQABJAAkgCSAAJIAEkASSABJAA0vse9+FxHwDSl3pKKZfbDJAE0D/mByDRA5AAMj8AJepJ/ggGkAByeAFED0D0ACQBZH4AogcgASTzAxA9AAmgjucn/EEYQA4vgASQ+QGIHoAkgMwPQPQAJIDMjwCiByB6ABJA5mchT1LTATm8ABJA5gcgegCSADI/ANEDkAAyPwKIHoAEUKfz40FYECCHF0D0ACSAzI+CANGzQ2cvwcF1HvzjXvUGH7njf1lQ6aEHIAFkfhqcnw4B0QNQem09ZesKkC9+AHJ4zQApRU8/gDqYn0b/wKjSIwvk8ALI4QUQPWl62gbk6gOQq88MkPnJ1dMqIHoAcnK5A5kfNQfI4QWQw8sCmR96Xp29Aa5WjjDzA1DXh2PHPyYEkO0BSACZH4AUpwegDW/QIb/CCZAAcngBRA9AitMD0I9v0IE/X2+BBJDDCyB6AMq9ACX/5x4LJIAcXgDRAxA9ALlBCyDzAxA9ANEDkOgByA0aIPMDED0A0SOABND+N2jzA5DDCyB6ABJA5kfZgFbeoOkByPYAJIDMD0D0CKAVN2h6ALI9AAkg8wNQ0AWIHoBsD0ACyPwARI8AWnGDpgcgAeTwAogegOgRQJ/coAWQ+QFo3/mhZ6NO43XyKsgCCSABJIAkgASQABJAEkACSAAJIAkgASSABJAEkAASQAJIAEkACSABJIAkgASQABJA0lJPD6PQVXX9uQoAAAAASUVORK5CYII=", "icon-512.png": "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"};
for (const [icon, data] of Object.entries(PWA_ICONS))
  await writeFile(resolve(destination,"assets/icons",icon), Buffer.from(data, "base64"));

await mkdir(resolve(destination,"assets/social"),{recursive:true});
await cp(resolve(root,"assets/social/og-default.png"),resolve(destination,"assets/social/og-default.png"));

// Vendored Tesseract worker script (same-origin worker; the site CSP forbids
// blob: workers, and tesseract.js defaults to a blob worker, which left the
// OCR page stuck on "Loading local English OCR engine…"). The worker file is
// a verbatim copy of tesseract.js@6.0.1/dist/worker.min.js; see
// assets/vendor/tesseract/README.md. Only the worker script is vendored;
// the core and language data still load from the version-pinned CDN.
await mkdir(resolve(destination, "assets/vendor/tesseract"), { recursive: true });
await cp(resolve(root, "assets/vendor/tesseract/worker.min.js"), resolve(destination, "assets/vendor/tesseract/worker.min.js"));

// Vendored pdf.js worker script (same-origin module worker; pdf.js wraps a
// cross-origin workerSrc in a blob: URL, which the site CSP forbids, so the
// CDN workerSrc fell back to the main-thread fake worker on every OCR run).
// The worker file is a verbatim copy of
// pdfjs-dist@4.10.38/build/pdf.worker.min.mjs; see assets/vendor/pdfjs/README.md.
// Only the worker script is vendored; the main pdf.min.mjs module still
// loads from the version-pinned CDN.
await mkdir(resolve(destination, "assets/vendor/pdfjs"), { recursive: true });
await cp(resolve(root, "assets/vendor/pdfjs/pdf.worker.min.mjs"), resolve(destination, "assets/vendor/pdfjs/pdf.worker.min.mjs"));

// Only reviewed, fictional public media; renderer sources and private recordings stay excluded.
await mkdir(resolve(destination,"assets/product-film"),{recursive:true});
for(const media of ["overview.mp4","poster.webp","overview.vtt","feature-evidence.webp","feature-review.webp","feature-editor.webp","feature-export.webp"])
  await cp(resolve(root,"assets/product-film",media),resolve(destination,"assets/product-film",media));

// Explicit fictional examples only; never recursively copy arbitrary documents.
const samples = [
  "fictional-rfp.txt", "fictional-company-evidence.txt",
  "illustrative-compliance-matrix.csv", "illustrative-compliance-matrix.xlsx",
  "illustrative-proposal-draft.docx", "illustrative-proposal-draft.pdf",
  "fictional-nofo.txt", "illustrative-grant-matrix.csv",
  "fictional-workspace-package.zip", "workspace-evidence.png", "workspace-editor.png", "workspace-review.png", "evaluation-scorecard.csv"
];
await mkdir(resolve(destination, "samples"), { recursive: true });
for (const sample of samples) await cp(resolve(root, "samples", sample), resolve(destination, "samples", sample));

// Vulnerability disclosure file; copied explicitly like the other public files above.
await mkdir(resolve(destination, ".well-known"), { recursive: true });
await cp(resolve(root, ".well-known", "security.txt"), resolve(destination, ".well-known", "security.txt"));

// RFC 9728 protected-resource metadata for the MCP server; the file has no
// extension so the public-build test's no-.json rule still holds, and
// netlify.toml sets its Content-Type to application/json.
await cp(resolve(root, ".well-known", "oauth-protected-resource"), resolve(destination, ".well-known", "oauth-protected-resource"));

// OpenAI apps domain challenge (Nov 25, 2026): the plugin dashboard issues
// one token per submission and requires it verbatim at
// /.well-known/openai-apps-challenge, plain text, no redirect. The file
// holds only the token bytes (no trailing newline); netlify.toml sets its
// Content-Type to text/plain. If OpenAI issues a new token on resubmission,
// replace the file contents; do not leave two tokens in it.
await cp(resolve(root, ".well-known", "openai-apps-challenge"), resolve(destination, ".well-known", "openai-apps-challenge"));

// Muse server-ownership challenge (Nov 20, 2026): the connector platform
// requires this file at /.well-known/muse-challenge/<token>, plain text.
// Challenge expires Nov 26, 2026; remove the file after verification passes.
await mkdir(resolve(destination, ".well-known", "muse-challenge"), { recursive: true });
await cp(resolve(root, ".well-known", "muse-challenge", "1fbce084affcdd5b891fcea39de3dc8ae80afcd5e13af44e8328fcd01daafb7a"), resolve(destination, ".well-known", "muse-challenge", "1fbce084affcdd5b891fcea39de3dc8ae80afcd5e13af44e8328fcd01daafb7a"));
