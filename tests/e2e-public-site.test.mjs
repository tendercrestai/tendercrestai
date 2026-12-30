import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

const read = (path) => readFile(new URL("../" + path, import.meta.url), "utf8");

// E2E audit Dec 9, 2026 (logged-out) + logged-in UX analysis, PR1 public
// site slice. Each test names the finding it guards; the fix it guards is
// the root cause, not the symptom (see the comments).

test("#3 branded 404 is published and obvious URLs redirect to real destinations", async () => {
  await import("../scripts/build-site.mjs");
  const root = new URL("../", import.meta.url);
  const files = await readdir(new URL("dist/", root), { recursive: true });
  assert.ok(files.includes("404.html"), "404.html is published to dist/");
  const notFound = await readFile(new URL("dist/404.html", root), "utf8");
  assert.match(notFound, /This page does not exist or has moved/);
  assert.match(notFound, /href="\/"/);
  assert.match(notFound, /href="\/tools\/shredder"/);
  assert.match(notFound, /href="\/auth\.html\?mode=signup"/);
  // No bare Netlify 404: the page carries site chrome.
  assert.match(notFound, /<!-- @site-header -->|site-header|TenderCrest AI/);
  const build = await read("scripts/build-site.mjs");
  assert.match(build, /"404\.html"/);
  const toml = await read("netlify.toml");
  for (const [from, to] of [
    ["/signin", "/auth.html"],
    ["/sign-in", "/auth.html"],
    ["/signup", "/auth.html?mode=signup"],
    ["/faq", "/#workspace-access"],
    ["/grants", "/grants.html"],
    ["/grant", "/grants"],
    ["/knowledge-base", "/knowledge-base.html"],
    ["/consultant", "/consultant.html"],
  ]) {
    assert.match(toml, new RegExp(`from\\s*=\\s*"${from.replace("/", "\\/")}"`));
    assert.ok(toml.includes(`to = "${to}"`), `${from} redirects to ${to}`);
  }
  assert.ok(!toml.includes('from = "/signin"\n  to = "/auth.html"\n  status = 200'), "auth redirects are 301s, not rewrites");
});

test("#4 free shredder keeps its on-screen output and shows remaining uses first", async () => {
  const shredder = await read("shredder.html");
  assert.match(shredder, /id="result-download"/);
  assert.match(shredder, /Download these results/);
  assert.match(shredder, /id="result-copy"/);
  assert.match(shredder, /Copy results/);
  assert.match(shredder, /id="result-save-status"/);
  // The remaining-uses line exists before any use: static text in the HTML,
  // replaced by the live count once the quota call returns.
  assert.match(shredder, /id="quota-status"[^>]*>Checking your remaining free uses/);
  const bidCheck = await read("bid-check.html");
  assert.match(bidCheck, /id="quota-status"[^>]*>Checking your remaining free uses/);
  const client = await read("assets/free-tools.mjs");
  // Download/copy are built from the result already in memory: no new API
  // call, no email gate. The full matrix download is ungated too (Dec 12).
  assert.match(client, /function resultText\(d\)/);
  assert.match(client, /result-download/);
  assert.match(client, /result-copy/);
  assert.match(client, /navigator\.clipboard\.writeText/);
  // Root cause of the missing counter: on any quota-call failure the line
  // was blanked (workspace note only, empty for anonymous users). The
  // fallback now states the limit instead of showing nothing.
  assert.match(client, /Five free uses per IP per day, shared between the shredder and the bid checker/);
  assert.ok(!client.includes("el.textContent=workspaceNote.trim();"), "blank-on-failure fallback is gone");
  // Signed-in users are pointed at the workspace, where shreds save.
  assert.match(client, /Continue in your workspace/);
});

test("#5 grant pricing matches the code: same capabilities, volume only", async () => {
  const pricing = await read("pricing.html");
  // The code enforces no per-plan capability: plans differ only by allowance
  // (1/5/15 in netlify/functions/lib/customer-care.js). The Starter card
  // used to omit the three features entirely, which made the Plus sentence
  // read as if they were Plus extras. All three cards now list them.
  for (const section of ["grant-starter", "grant-plus", "grant-pro"]) {
    const start = pricing.indexOf(`id="${section}"`);
    const end = pricing.indexOf("</section>", start);
    const card = pricing.slice(start, end);
    assert.match(card, /Budget table and narrative/);
    assert.match(card, /AI-use disclosure note/);
    assert.match(card, /Plain-English eligibility check/);
  }
  assert.ok(!pricing.includes("Budget table and narrative, AI-use disclosure note, and plain-English eligibility check are included on every grant plan"),
    "the ambiguous Plus sentence is gone");
  // RFP knowledge-base tiers were invented copy: no plan gating exists in
  // code (the only 'Digest' in code is a company-profile field, all plans).
  assert.ok(!pricing.includes("Full past performance knowledge base"), "no Growth KB tier");
  assert.ok(!pricing.includes("Dedicated Knowledge Base Digest"), "no Enterprise KB tier");
  assert.match(pricing, /<td>Knowledge base<\/td><td>Included<\/td><td>Included<\/td><td>Included<\/td>/);
  assert.match(pricing, /The knowledge base is the same on every RFP plan/);
  const plans = await read("netlify/functions/lib/customer-care.js");
  assert.match(plans, /'grant-starter':\{[^}]*allowance:1,/);
  assert.match(plans, /'grant-plus':\{[^}]*allowance:5,/);
  assert.match(plans, /'grant-pro':\{[^}]*allowance:15,/);
});

test("#11 trial CTAs route new visitors to signup, not login", async () => {
  const pricing = await read("pricing.html");
  assert.match(pricing, /\/auth\.html\?mode=signup&next=checkout&plan=/);
  assert.ok(!pricing.includes("/auth.html?next=checkout&plan="), "no login-first trial URL on pricing");
  const homepage = await read("index.html");
  assert.match(homepage, /\/auth\.html\?mode=signup&next=checkout&plan=/);
  assert.ok(!homepage.includes("/auth.html?next=checkout&plan="), "no login-first trial URL on homepage");
  const demo = await read("assets/interactive-demo.mjs");
  assert.match(demo, /\/auth\.html\?mode=signup&next=workspace/);
  // Signup-intent links only: returning-user sign-in links keep login.
  assert.match(await read("compliance.html"), /\/auth\.html\?next=compliance/);
});

test("#12 consultant workspace has a real public page, not an affiliate signup", async () => {
  const page = await read("consultant.html");
  assert.match(page, /separate workspace for each client/);
  assert.match(page, /Create an organization for each client/);
  assert.match(page, /Project access is explicit/);
  assert.match(page, /per-client usage/);
  assert.match(page, /href="\/workspace\.html"/);
  assert.match(page, /href="\/pricing"/);
  const partners = await read("partners.html");
  assert.match(partners, /href="\/consultant\.html"><strong>Proposal services partners<\/strong>/);
  assert.ok(!partners.includes('<a href="/affiliates"><strong>Proposal services partners</strong></a>'),
    "partners no longer points consultants at the affiliate signup");
  const build = await read("scripts/build-site.mjs");
  assert.match(build, /"consultant\.html"/);
  // The redirect-coverage guard requires every clean-URL 200 rewrite to be
  // tagged: the new public pages belong in PUBLIC_PAGES (both URL forms).
  const ads = await read("assets/google-ads.mjs");
  for (const p of ["'/consultant.html'", "'/consultant'", "'/knowledge-base.html'", "'/knowledge-base'"]) {
    assert.ok(ads.includes(p), `PUBLIC_PAGES must list ${p}`);
  }
});

test("#13 knowledge base has a public page and samples has a grant pack", async () => {
  const page = await read("knowledge-base.html");
  assert.match(page, /private library of your company's documents/);
  assert.match(page, /Private by default/);
  assert.match(page, /href="\/knowledge\.html"/);
  assert.match(page, /included on every RFP and grant plan/);
  const build = await read("scripts/build-site.mjs");
  assert.match(build, /"knowledge-base\.html"/);
  const samples = await read("samples.html");
  assert.ok(!samples.includes("There is no grant sample pack yet"), "grant pack exists now");
  assert.match(samples, /href="\/samples\/fictional-nofo\.txt"/);
  assert.match(samples, /href="\/samples\/illustrative-grant-matrix\.csv"/);
  const nofo = await read("samples/fictional-nofo.txt");
  assert.match(nofo, /PREPARED FICTIONAL EXAMPLE/);
  assert.match(nofo, /Notice of Funding Opportunity/);
  assert.match(nofo, /AI-use disclosure/);
  const matrix = await read("samples/illustrative-grant-matrix.csv");
  assert.match(matrix, /PREPARED FICTIONAL EXAMPLE/);
  assert.match(matrix, /G1,/);
  assert.match(matrix, /G4,/);
  assert.match(build, /"fictional-nofo\.txt"/);
  assert.match(build, /"illustrative-grant-matrix\.csv"/);
});

test("#14 demo: no raw codes, rounding shown, video duration, grant demo", async () => {
  const { scenarios, proposalFor, weightedScore } = await import("../assets/demo-data.mjs");
  assert.equal(weightedScore(scenarios[0]), 68.5);
  assert.equal(scenarios[0].score, 68);
  const summary = proposalFor(scenarios[0]).find(([t]) => t === "Compliance summary")[1];
  assert.ok(!summary.includes("sla:"), "no raw sla: code in the compliance summary");
  assert.ok(!summary.includes("iso:"), "no raw iso: code in the compliance summary");
  assert.match(summary, /Sample RFP §2\.1/);
  assert.ok(scenarios.some((s) => s.id === "grant"), "grant-mode demo scenario exists");
  const demo = await read("assets/interactive-demo.mjs");
  assert.match(demo, /Weighted score:/);
  assert.match(demo, /rounded down to the whole number/);
  assert.match(demo, /Choose a fictional example/);
  const demoHtml = await read("demo.html");
  // Root cause of the 0:00 total: preload="none" fetched no metadata, so
  // the browser had no duration until play. Metadata preload fixes it.
  assert.doesNotMatch(demoHtml, /<video[\s>]/);
  assert.match(demoHtml, /product-overview/);
  assert.ok(!demoHtml.includes('preload="none"'), "no preload=none video left");
});

test("#15 shredder explains chunks and the authorization checkbox", async () => {
  const shredder = await read("shredder.html");
  assert.match(shredder, /Long documents are read in sections \(called "chunks"\)/);
  assert.match(shredder, /Only shred documents you are allowed to share/);
  const bidCheck = await read("bid-check.html");
  assert.match(bidCheck, /Only check documents you are allowed to share/);
  // Ungated export (Archit, Dec 12, 2026): CSV/XLSX download, no email.
  assert.match(shredder, /Download the full compliance matrix/);
  assert.match(shredder, /id="matrix-csv-button"/);
  assert.match(shredder, /id="matrix-xlsx-button"/);
  assert.match(shredder, /Email address \(optional\)/);
  assert.doesNotMatch(shredder, /Enter your email to request the full matrix/);
  assert.doesNotMatch(shredder, /id="matrix-email"[^>]*required/);
});

test("#16 copy nits: honeypot hidden, teardown counts explained, terms/security verified", async () => {
  const contact = await read("contact.html");
  assert.match(contact, /<p class="honeypot" aria-hidden="true">/);
  assert.match(contact, /\.honeypot\{position:absolute;left:-9999px/);
  const { indexBody } = await import("../scripts/lib/teardowns.mjs");
  const allGaps = indexBody([{
    slug: "x", title: "T", agencyType: "Federal", valueBand: "V",
    requirementCount: 23, gapCount: 23, basis: "anonymized-shredder-output",
    publicationStatus: "reviewed", dealBreakers: ["Fix it. Later."],
  }]);
  assert.match(allGaps, /23 extracted requirements · 23 review gaps \(every requirement is a gap here because no bidder response or evidence was supplied\)/);
  const someGaps = indexBody([{
    slug: "y", title: "U", agencyType: "State", valueBand: "V",
    requirementCount: 47, gapCount: 9, basis: "anonymized-shredder-output",
    publicationStatus: "reviewed", dealBreakers: ["Fix it. Later."],
  }]);
  assert.ok(!someGaps.includes("every requirement is a gap here"), "explanation only when all requirements are gaps");
  // Terms already names grant plans in trial/billing (audit claim was
  // stale); lock it in so it cannot regress silently.
  const terms = await read("terms.html");
  assert.match(terms, /Grant Starter \$19 per month \(1 grant\)/);
  assert.match(terms, /a grant trial includes 1 grant on Grant Starter, 5 on Grant Plus, or 15 on Grant Pro/);
  // Security sentence is complete in source (audit saw a truncated render).
  const security = await read("security.html");
  assert.match(security, /Release operations currently accept Netlify's all-scope secret limitation; Functions-only secret scoping is unavailable on the current plan\./);
});

test("#17 + UX #1 + UX #9: plain language and one start-here path on the homepage", async () => {
  const homepage = await read("index.html");
  // Hero: no run-on RFP+Grant paragraph, RFP expanded on first use.
  // (The subtitle wraps across lines in the HTML, hence \s+.)
  assert.match(homepage, /Turn a government or commercial RFP, a Request for Proposal, into a\s+finished proposal/);
  assert.match(homepage, /Grant Mode does the same for grants/);
  assert.ok(!homepage.includes("together—then export the saved revision"), "hero run-on is gone");
  // NOFO is a document type, not a source: out of the Sources chips.
  assert.ok(!homepage.includes('<span class="badge-pill">NOFO</span>'), "NOFO is not listed as a source");
  assert.match(homepage, /a Notice of Funding Opportunity, the official announcement that describes a grant, its rules, and its deadline/);
  // One front door, signposted.
  assert.match(homepage, /id="start-here-title">New here\? Start here\./);
  assert.match(homepage, /1\. See what it does \(2 minutes\)/);
  assert.match(homepage, /2\. Try it on your own document \(free\)/);
  assert.match(homepage, /3\. Start a proposal\./);
  // Plain-language subtitles under headings that stood alone.
  assert.match(homepage, /Four steps, in order: find what the buyer asks for, gather your evidence, draft together, export the final package\./);
  assert.match(homepage, /How a proposal moves through the workspace, step by step\./);
  assert.match(homepage, /Free tools, comparisons, and examples to look through next\./);
  assert.match(homepage, /Plain answers to the questions new customers ask most\./);
  // No em dash in the rewritten hero.
  const hero = homepage.slice(homepage.indexOf("Turn a government or commercial RFP"), homepage.indexOf("Built for consultancies, nonprofits, and proposal teams.") + 60);
  assert.ok(!hero.includes("—"), "rewritten hero has no em dash");
  // First-use NOFO expansions on the other public pages.
  assert.match(await read("pricing.html"), /NOFO, a Notice of Funding Opportunity/);
  assert.match(await read("bid-check.html"), /NOFO, a Notice of Funding Opportunity/);
  assert.match(await read("samples.html"), /NOFO, a Notice of Funding Opportunity/);
  assert.match(await read("about.html"), /NOFO, a Notice of Funding Opportunity/);
  assert.match(await read("product.html"), /NOFO \(a Notice of Funding Opportunity/);
});
