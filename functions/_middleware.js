// Search engines (Dec 2 2026, store went Public): let Google index the home page, never a list.
// The home page and every shared list are the same file (index.html, list = ?list=<code>), and
// _headers can't see query strings, so the page ships "noindex" and this function lifts it only for
// the plain home page on nfawishlist.com (no list/edit/start/sign-in parameters; ?ref= and utm_* are
// fine). Anything unexpected (a tag not found, another host, a preview deploy) leaves noindex on.
const HOST = "nfawishlist.com";
const HARMLESS = /^(ref|utm_[a-z]+)$/;

export const SEO = {
  title: "NFA Wishlist: a free gift wishlist for small and local shops",
  description: "A free Chrome extension for saving gifts from independent shops. Share your wishlist with friends and family; they quietly mark what they've gifted so nobody doubles up. No Amazon, ever.",
};

const JSON_LD = JSON.stringify({
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "WebSite", name: "NFA Wishlist", url: `https://${HOST}/` },
    {
      "@type": "SoftwareApplication",
      name: "NFA Wishlist",
      applicationCategory: "BrowserApplication",
      operatingSystem: "Chrome",
      description: SEO.description,
      url: `https://${HOST}/`,
      downloadUrl: "https://chromewebstore.google.com/detail/nfa-wishlist/kpbhoejlnjkkidpikidifjinhalmlfam",
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    },
  ],
});

export function isIndexableHome(url) {
  if (url.hostname !== HOST || url.pathname !== "/") return false;
  for (const key of url.searchParams.keys()) if (!HARMLESS.test(key)) return false;
  return true;
}

const esc = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

// Returns the home page HTML made indexable, or null if any expected tag is missing.
export function makeIndexable(html) {
  const swaps = [
    [/<title>[^<]*<\/title>/, `<title>${esc(SEO.title)}</title>`],
    [/<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${esc(SEO.description)}" />`],
    [/<meta name="robots" content="noindex, nofollow" \/>/,
      `<meta name="robots" content="index, follow" />\n  <meta name="apple-itunes-app" content="app-id=6845801367" />\n  <link rel="canonical" href="https://${HOST}/" />\n  <script type="application/ld+json">${JSON_LD.replace(/</g, "\\u003c")}</script>`],
  ];
  for (const [re, to] of swaps) {
    if (!re.test(html)) return null;
    html = html.replace(re, to);
  }
  return html;
}

// Link previews for a list (Dec 7): when a list link is pasted into Messages, Slack and so on, the
// preview shows the list's own name ("Sean's 2026 holiday wishlist") instead of the home page's line.
// Lists stay noindex. Only the title is read, through the same public RPC friends and family use
// (null for unknown lists and anonymous owners → page left as it is). 1.5 s at most, else unchanged.
const SUPABASE_URL = "https://tpwsbimymlyjcotkvrqd.supabase.co";
const SUPABASE_KEY = "sb_publishable_5HemwcVGfv4cQWptic96WQ_ulh7PcjO"; // public by design, same as config.js
export const LIST_DESCRIPTION = "Gifts from small and local shops. Mark what you give, so nobody doubles up.";

export async function fetchListTitle(slug) {
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(slug || "")) return null;
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_shared_list`, {
      method: "POST",
      headers: { apikey: SUPABASE_KEY, "content-type": "application/json" },
      body: JSON.stringify({ p_slug: slug }),
      signal: AbortSignal.timeout(1500),
    });
    if (!r.ok) return null;
    const d = await r.json();
    const t = d && typeof d.title === "string" ? d.title.replace(/\s+/g, " ").trim().slice(0, 120) : "";
    return t || null;
  } catch (e) {
    return null;
  }
}

// Returns the page HTML with the list's name in the title and link-preview tags, or null if a tag is missing.
export function withListPreview(html, title) {
  const swaps = [
    [/<title>[^<]*<\/title>/, `<title>${esc(title)} · NFA Wishlist</title>`],
    [/<meta property="og:title" content="[^"]*" \/>/, `<meta property="og:title" content="${esc(title)}" />`],
    [/<meta property="og:description" content="[^"]*" \/>/, `<meta property="og:description" content="${esc(LIST_DESCRIPTION)}" />`],
  ];
  for (const [re, to] of swaps) {
    if (!re.test(html)) return null;
    html = html.replace(re, () => to);
  }
  return html;
}

const rewritten = (res, html, extra) => {
  const headers = new Headers(res.headers);
  headers.delete("Content-Length");
  headers.delete("ETag");
  if (extra) extra(headers);
  return new Response(html, { status: 200, headers });
};

export async function onRequest(ctx) {
  const res = await ctx.next();
  if (ctx.request.method !== "GET" || res.status !== 200) return res;
  if (!(res.headers.get("content-type") || "").includes("text/html")) return res;
  const url = new URL(ctx.request.url);
  if (url.pathname === "/" && url.searchParams.has("list")) {
    const title = await fetchListTitle(url.searchParams.get("list"));
    if (!title) return res;
    const html = withListPreview(await res.clone().text(), title);
    return html ? rewritten(res, html) : res; // X-Robots-Tag noindex stays
  }
  if (!isIndexableHome(url)) return res;
  const html = makeIndexable(await res.clone().text());
  if (!html) return res;
  return rewritten(res, html, (h) => h.delete("X-Robots-Tag"));
}
