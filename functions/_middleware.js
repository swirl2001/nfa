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
      `<meta name="robots" content="index, follow" />\n  <link rel="canonical" href="https://${HOST}/" />\n  <script type="application/ld+json">${JSON_LD.replace(/</g, "\\u003c")}</script>`],
  ];
  for (const [re, to] of swaps) {
    if (!re.test(html)) return null;
    html = html.replace(re, to);
  }
  return html;
}

export async function onRequest(ctx) {
  const res = await ctx.next();
  if (ctx.request.method !== "GET" || res.status !== 200) return res;
  if (!(res.headers.get("content-type") || "").includes("text/html")) return res;
  if (!isIndexableHome(new URL(ctx.request.url))) return res;
  const html = makeIndexable(await res.clone().text());
  if (!html) return res;
  const headers = new Headers(res.headers);
  headers.delete("X-Robots-Tag");
  headers.delete("Content-Length");
  headers.delete("ETag");
  return new Response(html, { status: 200, headers });
}
