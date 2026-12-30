// Build-time SEO prerender for opportunity lanes (Dec 24, 2026).
// Lane pages are static HTML with JS-rendered feeds, so crawlers saw an
// empty shell. At build time we fetch each lane's own production feed
// function (same POST the page makes), and inject a static snapshot:
// open count, updated timestamp, top 10 notices (title, agency, posted,
// deadline, source link only, never full solicitation text), plus
// CollectionPage + ItemList + dateModified JSON-LD. Any feed failure
// degrades to a static freshness section; the build never fails on a
// feed outage. Set SEO_PRERENDER=off to skip network fetches.
export const LANES = [
  { file: "opportunities.html", route: "/opportunities", fn: "opportunities", name: "SAM.gov federal contract opportunities" },
  { file: "nyc-opportunities.html", route: "/opportunities/nyc", fn: "nyc-opportunities", name: "NYC contract opportunities" },
  { file: "grants-opportunities.html", route: "/opportunities/grants", fn: "grants-opportunities", name: "Grants.gov federal grant opportunities" },
  { file: "la-opportunities.html", route: "/opportunities/los-angeles", fn: "la-opportunities", name: "Los Angeles RAMP contract opportunities" },
  { file: "delaware-opportunities.html", route: "/opportunities/delaware", fn: "delaware-opportunities", name: "Delaware open bids" },
  { file: "montgomery-opportunities.html", route: "/opportunities/montgomery-county", fn: "montgomery-opportunities", name: "Montgomery County MD contract opportunities" },
  { file: "dc-opportunities.html", route: "/opportunities/dc", fn: "dc-opportunities", name: "DC PASS contract opportunities" },
  { file: "webs-opportunities.html", route: "/opportunities/washington", fn: "webs-opportunities", name: "Washington WEBS bids" },
  { file: "california-grants-opportunities.html", route: "/opportunities/california-grants", fn: "california-grants-opportunities", name: "California grant opportunities" },
  { file: "canada-opportunities.html", route: "/opportunities/canada", fn: "canada-opportunities", name: "Canada federal tender opportunities" },
  { file: "usac-erate-opportunities.html", route: "/opportunities/usac-erate", fn: "usac-erate-opportunities", name: "USAC E-Rate Form 470 opportunities" },
  { file: "uk-find-a-tender-opportunities.html", route: "/opportunities/uk-find-a-tender", fn: "uk-find-a-tender-opportunities", name: "UK Find a Tender opportunities" },
  { file: "uk-contracts-finder-opportunities.html", route: "/opportunities/uk-contracts-finder", fn: "uk-contracts-finder-opportunities", name: "UK Contracts Finder opportunities" },
  { file: "world-bank-opportunities.html", route: "/opportunities/world-bank", fn: "world-bank-opportunities", name: "World Bank procurement opportunities" },
];
const BASE = process.env.SEO_FEED_BASE || "https://www.tendercrestai.com";
const jsonLd = (o) => JSON.stringify(o).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const day = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10); };

export async function fetchLane(lane, fetchImpl = fetch) {
  if (process.env.SEO_PRERENDER === "off") return null;
  try {
    const r = await fetchImpl(`${BASE}/.netlify/functions/${lane.fn}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "search", keyword: "", page: 0 }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return null;
    const d = await r.json();
    if (!Array.isArray(d.items)) return null;
    return { total: Number(d.total) || d.items.length, items: d.items.slice(0, 10), checkedAt: d.checkedAt || new Date().toISOString() };
  } catch { return null; }
}

export function laneSnapshot(lane, data, buildDate) {
  const updated = data ? day(data.checkedAt) || buildDate : buildDate;
  const items = data?.items || [];
  const list = items.map((x) => {
    const meta = [x.agency, x.posted ? `Posted ${day(x.posted)}` : "", x.deadline ? `Deadline ${day(x.deadline)}` : ""].filter(Boolean).join(" · ");
    const title = x.url ? `<a href="${esc(x.url)}" rel="noopener noreferrer">${esc(x.title)}</a>` : esc(x.title);
    return `<li>${title}${meta ? ` <span>${esc(meta)}</span>` : ""}</li>`;
  }).join("");
  const count = data ? `<p><strong>${data.total.toLocaleString("en-US")} open notices</strong> in this feed. Updated <time datetime="${updated}">${updated}</time>. Search below for the live list, and verify every deadline on the original notice.</p>` : `<p>Updated <time datetime="${updated}">${updated}</time>. Search below for the live list, and verify every deadline on the original notice.</p>`;
  const section = `<section aria-labelledby="latest-notices"><h2 id="latest-notices">Latest open notices</h2>${count}${list ? `<ol>${list}</ol>` : ""}</section>`;
  const schema = {
    "@context": "https://schema.org", "@type": "CollectionPage", name: lane.name,
    url: `https://www.tendercrestai.com${lane.route}`, dateModified: updated,
    mainEntity: { "@type": "ItemList", numberOfItems: data?.total || items.length,
      itemListElement: items.map((x, i) => ({ "@type": "ListItem", position: i + 1, name: String(x.title || ""), ...(x.url ? { url: String(x.url) } : {}) })) },
  };
  return section + `<script type="application/ld+json">${jsonLd(schema)}</script>`;
}

export function hubSnapshot(results, buildDate) {
  const rows = LANES.map((lane, i) => {
    const d = results[i];
    const fresh = d ? `${d.total.toLocaleString("en-US")} open notices, updated ${day(d.checkedAt) || buildDate}` : `updated ${buildDate}`;
    return `<li><a href="${lane.route}">${esc(lane.name)}</a>: ${esc(fresh)}.</li>`;
  }).join("");
  const schema = {
    "@context": "https://schema.org", "@type": "CollectionPage",
    name: "Government contract and grant opportunities: all free feeds",
    url: "https://www.tendercrestai.com/opportunities/all", dateModified: buildDate,
    mainEntity: { "@type": "ItemList", numberOfItems: LANES.length,
      itemListElement: LANES.map((lane, i) => ({ "@type": "ListItem", position: i + 1, name: lane.name, url: `https://www.tendercrestai.com${lane.route}` })) },
  };
  return `<section aria-labelledby="feed-freshness"><h2 id="feed-freshness">Feed freshness</h2><p>Latest snapshot <time datetime="${buildDate}">${buildDate}</time>. Counts refresh at each site build; search any lane for the live list.</p><ul>${rows}</ul></section>`
    + `<script type="application/ld+json">${jsonLd(schema)}</script>`;
}

export async function prerenderSeo(readDist, writeDist, buildDate, fetchImpl = fetch) {
  const results = await Promise.all(LANES.map((lane) => fetchLane(lane, fetchImpl)));
  for (const [i, lane] of LANES.entries()) {
    const html = await readDist(lane.file);
    if (html.includes("<!-- @seo-snapshot -->"))
      await writeDist(lane.file, html.replace("<!-- @seo-snapshot -->", () => laneSnapshot(lane, results[i], buildDate)));
  }
  const hub = await readDist("opportunities-all.html");
  if (hub.includes("<!-- @seo-hub-snapshot -->"))
    await writeDist("opportunities-all.html", hub.replace("<!-- @seo-hub-snapshot -->", () => hubSnapshot(results, buildDate)));
  return results.map((r, i) => ({ lane: LANES[i].route, ok: Boolean(r), total: r?.total || 0 }));
}
