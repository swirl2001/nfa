// nfawishlist.com/api/preview — read a product page for the owner's "Add item" (Nov 28 2026).
// POST {url, slug, token} → {name, description, image, price, currency, store} (any may be empty).
// Runs on Cloudflare Pages Functions. Browsers can't read other sites' pages, so this does it for the
// owner, the same way the extension reads a page (schema.org Product JSON-LD first, then Open Graph).
// Rules:
// - Owners only: slug + edit token must be valid (checked with the owner_details RPC), so this can't be
//   used as an open proxy. The extension's Add item (Dec 3) sends its Supabase sign-in instead
//   ({url, accessToken}, checked with Supabase /auth/v1/user), and only the NFA extension's own origins
//   get CORS headers (the extension has no host permissions, so it can't read shop pages itself).
// - No Amazon, ever (hard rule 1): Amazon links are refused before any fetch, on every redirect too,
//   and Amazon images are dropped.
// - Public web only: http(s), ports 80/443, no IP-address hosts, localhost or internal names.
// - Small and quick: ≤ 3 redirects, 6 s, first 1.5 MB of the page. Nothing is stored or logged.
const SUPABASE_URL = "https://tpwsbimymlyjcotkvrqd.supabase.co";
const SUPABASE_KEY = "sb_publishable_5HemwcVGfv4cQWptic96WQ_ulh7PcjO"; // public by design (same as site/config.js)
const MAX_BYTES = 1_500_000;
const TIME_LIMIT_MS = 6000;
const AMAZON = [
  /(^|\.)amazon\.[a-z.]+$/, /(^|\.)amzn\.(to|com|eu|asia)$/, /(^|\.)a\.co$/, /(^|\.)media-amazon\.com$/,
  /(^|\.)ssl-images-amazon\.com$/, /(^|\.)images-amazon\.com$/, /(^|\.)primevideo\.com$/, /(^|\.)audible\.[a-z.]+$/,
  /(^|\.)zappos\.com$/, /(^|\.)woot\.com$/, /(^|\.)shopbop\.com$/, /(^|\.)abebooks\.[a-z.]+$/, /(^|\.)wholefoodsmarket\.com$/,
];

// Chrome Web Store build first, then unpacked dev builds (same list as site/config.js extensionIds).
const EXTENSION_ORIGINS = ["kpbhoejlnjkkidpikidifjinhalmlfam", "fjfbofmpglahllnnbcbhcjnpbomablcp", "ndiaemjejodkomladnbdkhlopimhcnak"]
  .map((id) => `chrome-extension://${id}`);
export function corsHeaders(origin) {
  return EXTENSION_ORIGINS.includes(origin)
    ? { "access-control-allow-origin": origin, "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type", "access-control-max-age": "86400", vary: "Origin" }
    : {};
}

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
});

export function isAmazonHost(host) { return AMAZON.some((re) => re.test(String(host || "").toLowerCase())); }

// Only public web addresses: no IPs (v4/v6), no localhost / single-label / internal names, standard ports.
export function publicUrl(raw) {
  let u;
  try { u = new URL(raw); } catch (e) { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
  if (u.port && u.port !== "80" && u.port !== "443") return null;
  const h = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!h.includes(".") || h.startsWith("[") || /^[\d.]+$/.test(h) || /^0x/.test(h)) return null;
  if (/(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain|arpa)$/.test(h)) return null;
  return u;
}

async function handle({ request }) {
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "bad request" }, 400); }
  const { url, slug, token, accessToken } = body || {};
  const viaSite = typeof slug === "string" && typeof token === "string" && /^[A-Za-z0-9_-]{6,64}$/.test(slug) && /^[0-9a-f]{64}$/.test(token);
  const viaExtension = !viaSite && typeof accessToken === "string" && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(accessToken) && accessToken.length < 4096;
  if (!viaSite && !viaExtension) return json({ error: "owners only" }, 403);
  const start = publicUrl(String(url || "").trim());
  if (!start) return json({ error: "bad link" }, 400);
  if (isAmazonHost(start.hostname)) return json({ error: "no amazon" }, 400);

  // Owner check. Website: cheap read of the list's own note/address (a wrong slug/token answers null, not an
  // error). Extension: the sign-in must be a live Supabase session (anonymous ones count, like on the site).
  const ok = viaSite
    ? await fetch(`${SUPABASE_URL}/rest/v1/rpc/owner_details`, {
      method: "POST",
      headers: { apikey: SUPABASE_KEY, authorization: `Bearer ${SUPABASE_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ p_slug: slug, p_token: token }),
    }).then(async (r) => r.ok && (await r.json().catch(() => null)) !== null).catch(() => false)
    : await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_KEY, authorization: `Bearer ${accessToken}` } })
      .then(async (r) => r.ok && !!((await r.json().catch(() => null)) || {}).id).catch(() => false);
  if (!ok) return json({ error: "owners only" }, 403);

  const timer = AbortSignal.timeout(TIME_LIMIT_MS);
  let page, finalUrl = start;
  try {
    for (let hop = 0; ; hop++) {
      const res = await fetch(finalUrl.href, {
        redirect: "manual", signal: timer,
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; NFAWishlistPreview/1.0; +https://nfawishlist.com)",
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
          "accept-language": "en-US,en;q=0.8",
        },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        if (hop >= 3) return json({ error: "unreadable" }, 422);
        const next = publicUrl(new URL(res.headers.get("location"), finalUrl).href);
        if (!next) return json({ error: "unreadable" }, 422);
        if (isAmazonHost(next.hostname)) return json({ error: "no amazon" }, 400);
        finalUrl = next;
        continue;
      }
      if (!res.ok || !/html|xml/i.test(res.headers.get("content-type") || "")) return json({ error: "unreadable" }, 422);
      page = await readCapped(res, MAX_BYTES);
      break;
    }
  } catch (e) {
    return json({ error: "unreadable" }, 422);
  }
  const p = parseProduct(page, finalUrl.href);
  // Shopify shops: every product page has a data version at /products/<handle>.js with the exact price.
  if (p.price == null && /\/products\/[^/]+\/?$/.test(finalUrl.pathname) && /shopify/i.test(page)) {
    try {
      const js = new URL(finalUrl.pathname.replace(/\/$/, "") + ".js", finalUrl);
      const r = await fetch(js.href, { redirect: "manual", signal: timer, headers: { accept: "application/json" } });
      if (r.ok) Object.assign(p, fromShopify(JSON.parse(await readCapped(r, 400_000)), p, finalUrl.href));
    } catch (e) {}
  }
  if (!p.name && !p.image && p.price == null) return json({ error: "unreadable" }, 422);
  return json(p);
}

export async function onRequest(ctx) {
  const cors = corsHeaders(ctx.request.headers.get("origin") || "");
  if (ctx.request.method === "OPTIONS") return new Response(null, { status: Object.keys(cors).length ? 204 : 403, headers: cors });
  const res = ctx.request.method !== "POST" ? json({ error: "POST only" }, 405) : await handle(ctx);
  for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
  return res;
}

async function readCapped(res, max) {
  const reader = res.body.getReader();
  const chunks = []; let n = 0;
  while (n < max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); n += value.length;
  }
  try { reader.cancel(); } catch (e) {}
  const all = new Uint8Array(Math.min(n, max));
  let o = 0;
  for (const c of chunks) { const part = c.subarray(0, Math.min(c.length, all.length - o)); all.set(part, o); o += part.length; if (o >= all.length) break; }
  return new TextDecoder("utf-8", { fatal: false }).decode(all);
}

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", mdash: "—", ndash: "–", hellip: "…",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", trade: "™", reg: "®", copy: "©", deg: "°", times: "×", frac12: "½", eacute: "é" };
function decode(s) {
  return String(s || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    if (e[0] === "#") { const c = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m; }
    return ENT[e.toLowerCase()] ?? m;
  });
}
// Twice: some shops encode twice ("Amber &amp;amp; Moss" → "Amber & Moss"; Nov 29).
const plain = (s) => decode(decode(String(s || "").replace(/<[^>]*>/g, " ")).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g)) out[m[1].toLowerCase()] = decode(m[3] ?? m[4] ?? m[5] ?? "");
  return out;
}
export function parsePrice(v) {
  if (v == null) return null;
  const s = String(v).replace(/[^0-9.,]/g, "");
  if (!s) return null;
  let n = s;
  if (s.includes(",") && s.includes(".")) n = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (s.includes(",")) n = /,\d{2}$/.test(s) ? s.replace(",", ".") : s.replace(/,/g, "");
  const f = parseFloat(n);
  return Number.isFinite(f) && f >= 0 ? Math.round(f * 100) / 100 : null;
}
function shorten(s, max) {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > max * 0.5 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, "") + "…";
}

export function fromShopify(d, p, pageUrl) {
  const out = {};
  if (d && typeof d.title === "string" && d.title.trim()) out.name = plain(d.title).slice(0, 200);
  if (d && Number.isFinite(d.price)) out.price = Math.round(d.price) / 100; // cents
  if (!p.description && d && typeof d.description === "string") out.description = shorten(plain(d.description), 300);
  if (!p.image && d && d.featured_image) {
    try { const u = new URL(d.featured_image, pageUrl); u.protocol = "https:"; if (!isAmazonHost(u.hostname)) out.image = u.href; } catch (e) {}
  }
  return out;
}

// Same order as the extension's extract.js: JSON-LD Product, then Open Graph / product meta tags.
export function parseProduct(html, pageUrl) {
  const out = { name: "", description: "", image: "", price: null, currency: "", store: "" };
  try { out.store = new URL(pageUrl).hostname.replace(/^www\./, ""); } catch (e) {}
  const meta = {};
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const key = (a.property || a.name || a.itemprop || "").toLowerCase();
    const val = a.content ?? a.value;
    if (key && val != null && !(key in meta)) meta[key] = val.trim();
  }
  const products = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    const types = [].concat(node["@type"] || []).map((x) => String(x).toLowerCase());
    if (types.includes("product") || types.includes("productgroup")) products.push(node);
    if (node["@graph"]) walk(node["@graph"]);
    if (node.mainEntity) walk(node.mainEntity);
  };
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { walk(JSON.parse(m[1].trim())); } catch (e) {}
  }
  if (products.length) {
    const p = products[0];
    out.name = plain(p.name);
    if (typeof p.description === "string") out.description = plain(p.description);
    let img = p.image;
    if (Array.isArray(img)) img = img[0];
    if (img && typeof img === "object") img = img.url || img.contentUrl;
    if (img) out.image = String(img);
    let offers = p.offers || (Array.isArray(p.hasVariant) && p.hasVariant[0] && p.hasVariant[0].offers);
    if (Array.isArray(offers)) offers = offers[0];
    if (offers && offers.offers) offers = Array.isArray(offers.offers) ? offers.offers[0] : offers.offers;
    if (offers) {
      out.price = parsePrice(offers.price ?? offers.lowPrice ?? (offers.priceSpecification && offers.priceSpecification.price));
      out.currency = String(offers.priceCurrency || "");
    }
  }
  const title = (html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  if (!out.name) {
    out.name = plain(meta["og:title"] || meta["twitter:title"] || title || "");
    // "Pepper Mill | Heath Ceramics" → "Pepper Mill" when the end is the shop's own name.
    const site = plain(meta["og:site_name"] || "");
    if (site && out.name.length > site.length + 3) {
      const m = out.name.match(/^(.*\S)\s*[|–—·:-]\s*(.+)$/);
      if (m && m[2].toLowerCase() === site.toLowerCase()) out.name = m[1];
    }
  }
  if (!out.description) out.description = plain(meta["og:description"] || meta.description || meta["twitter:description"] || "");
  if (!out.image) out.image = meta["og:image:secure_url"] || meta["og:image"] || meta["twitter:image"] || meta["twitter:image:src"] || "";
  if (out.price == null) out.price = parsePrice(meta["product:price:amount"] || meta["og:price:amount"] || meta.price);
  if (!out.currency) out.currency = meta["product:price:currency"] || meta["og:price:currency"] || meta.pricecurrency || "";

  try {
    const img = out.image ? new URL(decode(out.image), pageUrl) : null;
    if (img && img.protocol === "http:") img.protocol = "https:";
    out.image = img && img.protocol === "https:" && !isAmazonHost(img.hostname) ? img.href.slice(0, 2000) : "";
  } catch (e) { out.image = ""; }
  out.name = out.name.slice(0, 200);
  out.description = shorten(out.description, 300);
  out.currency = /^[A-Za-z]{3}$/.test(out.currency) ? out.currency.toUpperCase() : "";
  return out;
}
