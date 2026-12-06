// Local gift guide (Dec 3 2026; Figma "Gift guide (Dec 3)"): nfawishlist.com/?guide[&zip=94110][&tab=charities]
// Gifts from independent shops near a ZIP code, and local groups to give to. Anything can go on your wishlist.
//   Data: site/guide/<ZIP>.json, made ahead of time by scripts/local-guide.mjs + scripts/guide-site-data.mjs
//         (OpenStreetMap shops → their own Shopify / WooCommerce stores; IRS charity list). Only the ZIPs in
//         site/guide/index.json have a guide so far.
//   Cards: computers show "+ Add to wishlist" and the shop name ↗ on hover (same overlay as wishlist cards);
//          once added, a ✓ stays on the photo (title "Remove from wishlist", click removes, Undo).
//          Touch screens: a full-width button under the details ("✓ On your wishlist" in grey once added).
//   Adding: signed in → your list (start_my_list makes one if you have none). Signed out → a sign-in card;
//           the gift waits in sessionStorage and is added when you come back signed in.
// Loaded before share.js and uses its helpers at run time ($, el, rpc, toast, money, openEmail, NFAAuth...).
// DOM built with textContent only, never innerHTML (shop data comes from other websites).

const GUIDE_DEFAULT_ZIP = "94110";
const GUIDE_ZIP_KEY = "nfa-guide-zip";      // localStorage: last ZIP looked at
const GUIDE_PENDING = "nfa-guide-add";       // sessionStorage: {key} to add after signing in
const PRODUCT_ORDER = ["Small gifts", "Art", "Crafts", "Electronics", "Clothing", "Food & drink"];
const PRICES = [
  { id: "u25", label: "Under $25", min: 0, max: 25 },
  { id: "25-50", label: "$25–50", min: 25, max: 50 },
  { id: "50-100", label: "$50–100", min: 50, max: 100 },
  { id: "100+", label: "$100+", min: 100, max: Infinity },
];
const G = {
  data: null, zip: "", tab: "shopping", cat: "All", miles: 1,
  prices: new Set(), sort: "",           // sort: "" (closest first), "low", "high"
  mine: null,                            // { slug, token } once we know your list
  minPos: 0,                             // lowest position on your list (new items go on top)
  onList: new Map(),                     // guide key → item id on your list
  busy: new Set(),
};

// ---- small helpers ----
const NS = "http://www.w3.org/2000/svg";
function svgIcon(kind) { // our own constant shapes, no page data
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("width", kind === "sliders" ? "20" : "16"); s.setAttribute("height", kind === "sliders" ? "20" : "16");
  s.setAttribute("fill", "none"); s.setAttribute("stroke", "currentColor"); s.setAttribute("stroke-width", "2");
  s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round"); s.setAttribute("aria-hidden", "true");
  const p = (d) => { const x = document.createElementNS(NS, "path"); x.setAttribute("d", d); s.append(x); };
  const c = (cx, cy) => { const x = document.createElementNS(NS, "circle"); x.setAttribute("cx", cx); x.setAttribute("cy", cy); x.setAttribute("r", "2.5"); x.setAttribute("fill", "var(--bg)"); s.append(x); };
  if (kind === "check") p("M5 12.5l4.5 4.5L19 7.5");
  if (kind === "pin") { p("M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"); const x = document.createElementNS(NS, "circle"); x.setAttribute("cx", "12"); x.setAttribute("cy", "9.5"); x.setAttribute("r", "2.5"); s.append(x); }
  if (kind === "sliders") { p("M3 8h18"); p("M3 16h18"); c(15, 8); c(8, 16); }
  return s;
}
const productKey = (p) => "p:" + p.url;
const charityKey = (c) => "c:" + c.link;
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return ""; } };
const milesText = (m) => (m < 0.1 ? "nearby" : `${m} mi`);

// ---------- page ----------
function showGuide() {
  setState("");
  document.body.classList.add("home", "guide-page");
  document.title = "Local gift guide · NFA Wishlist";
  setupNav("guide");
  setupHomeFoot();
  const box = $("#guide");
  box.hidden = false;
  buildGuide(box);
  const q = new URLSearchParams(location.search);
  G.tab = q.get("tab") === "charities" ? "charities" : "shopping";
  let zip = (q.get("zip") || "").trim();
  if (!/^\d{5}$/.test(zip)) { try { zip = localStorage.getItem(GUIDE_ZIP_KEY) || ""; } catch (e) {} }
  if (!/^\d{5}$/.test(zip)) zip = ""; // no ZIP yet → "Anywhere" (Dec 4)
  $("#gZip").value = zip;
  setTab(G.tab, false);
  loadZip(zip);
  loadMine().then(resumePendingAdd);
}

function buildGuide(box) {
  box.textContent = "";
  const head = el("div", { class: "g-head" },
    el("h1", { class: "title g-title", text: "Local gift guide" }),
    el("p", { class: "g-lead", text: "Gifts from independent shops near you, and local groups to give to. Add anything to your wishlist." }));

  // ZIP + distance | Shopping / Charities
  const zipIn = el("input", { id: "gZip", class: "g-zip-in", type: "text", inputmode: "numeric", autocomplete: "postal-code", maxlength: "5", placeholder: "ZIP code", "aria-label": "ZIP code" });
  const zipBox = el("label", { class: "g-zip" }, svgIcon("pin"), zipIn);
  zipIn.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); zipChanged(); } });
  zipIn.addEventListener("change", zipChanged);
  zipIn.addEventListener("input", () => { zipIn.value = zipIn.value.replace(/\D/g, "").slice(0, 5); if (zipIn.value.length === 5) zipChanged(); });
  const dist = el("select", { id: "gMiles", class: "g-select", "aria-label": "Distance" });
  for (const m of MILES) dist.append(el("option", { value: String(m), text: `Within ${m === 0.5 ? "½" : m} mile${m > 1 ? "s" : ""}` }));
  dist.append(el("hr"), el("option", { value: "any", text: "Anywhere" })); // Figma "Distance menu" (Dec 4)
  dist.value = "any"; // the options are fixed, so they show while the data loads
  dist.onchange = () => {
    if (dist.value === "any") {
      G.anywhere = true; G.milesChosen = true;
      if (G.data && !(G.data.anywhere || []).length) { showGuideSkeleton(); loadAnywhere().then((a) => { G.data.anywhere = a; renderGuide(); }); return; }
      renderGuide(); return;
    }
    if (!G.zip) { dist.value = "any"; note("Enter your ZIP code to see shops near you."); $("#gZip").focus(); return; }
    G.anywhere = false; G.miles = Number(dist.value); G.milesChosen = true; renderGuide();
  };
  const distWrap = el("div", { class: "g-select-wrap" }, dist);
  const tabs = el("div", { class: "g-tabs", role: "tablist", "aria-label": "Gift guide" });
  for (const [id, label] of [["shopping", "Shopping"], ["charities", "Charities"]]) {
    const t = el("button", { type: "button", class: "g-tab", role: "tab", id: `gTab-${id}`, "aria-controls": "gGrid", text: label });
    t.onclick = () => setTab(id, true);
    tabs.append(t);
  }
  const controls = el("div", { class: "g-controls" }, zipBox, distWrap, el("span", { class: "g-push" }), tabs);

  // filter icon | categories
  const fbtn = el("button", { type: "button", id: "gFilterBtn", class: "g-filter-btn", "aria-haspopup": "dialog", "aria-expanded": "false", "aria-label": "Filters", title: "Filters" }, svgIcon("sliders"), el("span", { id: "gFilterCount", class: "g-filter-count", hidden: true }));
  fbtn.onclick = (e) => { e.stopPropagation(); $("#gFilters").hidden ? openFilters() : closeFilters(); };
  const cats = el("nav", { id: "gCats", class: "g-cats", "aria-label": "Categories" });
  const catRow = el("div", { class: "g-cat-row" }, fbtn, el("span", { class: "g-divider", "aria-hidden": "true" }), cats);
  // Fade the edge where more categories are hidden (scrolls sideways on narrow screens and long cause lists).
  // Left: a hard edge at the divider while the filter icon shows (Shopping); a fade on Charities.
  const fades = () => {
    const max = cats.scrollWidth - cats.clientWidth;
    cats.classList.toggle("fade-l", cats.scrollLeft > 2 && $("#gFilterBtn").hidden);
    cats.classList.toggle("fade-r", max - cats.scrollLeft > 2);
  };
  cats.addEventListener("scroll", fades, { passive: true });
  window.addEventListener("resize", fades);
  new MutationObserver(fades).observe(cats, { childList: true });

  const pop = buildFilters();
  const grid = el("section", { id: "gGrid", class: "grid g-grid", role: "tabpanel", "aria-live": "polite" });
  const noteEl = el("p", { id: "gNote", class: "state g-note", role: "status", hidden: true });
  const src = el("p", { id: "gSource", class: "g-source" });
  // For shops (Dec 4; Figma "Shops: join / remove" 4): under the gifts, next to the sources line.
  const forShops = el("p", { class: "g-source g-for-shops" }, "Are you an independent shop? ", el("a", { class: "text-link inline", href: "shops", text: "Add your shop" }));
  // Notes sit right under the ZIP / distance row; categories stay directly above the grid (Sean, Dec 4).
  box.append(head, controls, noteEl, el("div", { class: "g-cat-wrap" }, catRow, pop), grid, src, forShops);
  document.addEventListener("click", (e) => { if (!$("#gFilters").hidden && !e.target.closest("#gFilters, #gFilterBtn")) closeFilters(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#gFilters").hidden) { closeFilters(); $("#gFilterBtn").focus(); } });
}

function setTab(id, push) {
  G.tab = id; G.cat = "All";
  for (const t of document.querySelectorAll(".g-tab")) {
    const on = t.id === `gTab-${id}`;
    t.setAttribute("aria-selected", on ? "true" : "false");
    t.tabIndex = on ? 0 : -1;
  }
  // Filters (price) and distance are for shopping; charities are listed by ZIP.
  $("#gFilterBtn").hidden = id !== "shopping";
  $(".g-divider").hidden = id !== "shopping";
  $(".g-select-wrap").hidden = id !== "shopping";
  if (id !== "shopping") closeFilters();
  if (push) saveUrl();
  if (G.data) renderGuide();
}

function saveUrl() {
  const q = new URLSearchParams();
  q.set("guide", "");
  if (G.zip) q.set("zip", G.zip);
  if (G.tab === "charities") q.set("tab", "charities");
  history.replaceState(null, "", `${location.pathname}?${q.toString().replace("guide=", "guide")}`);
}

// ---------- data ----------
function zipChanged() {
  const z = $("#gZip").value.trim();
  if (!/^\d{5}$/.test(z)) { note("Enter a 5-digit ZIP code."); return; }
  if (z !== G.zip) loadZip(z);
}
// Data (Dec 4): guide/index.json maps every covered ZIP to [region, lat, lon]; guide/<region>.json has every product
// in the region with its shop's map point, so distances are worked out here for any of the distance options;
// guide/charities/<zip>.json has the ZIP's local groups; guide/<region>-desc.json (descriptions) loads on the first add.
const MILES = [0.5, 1, 2, 5, 10, 25];
const NEAR_MAX = 10; // beyond this the page widens by itself and says so
const cache = { index: null, regions: {}, desc: {}, anywhere: null };
// "Anywhere" (Dec 4): independent shops that ship anywhere in the US (guide/anywhere.json; shipping from each Shopify
// store's own settings). Shown when there's no ZIP, when the ZIP isn't covered yet, and below thin local results.
const loadAnywhere = async () => (cache.anywhere = cache.anywhere || getJson("guide/anywhere.json").then((d) => (d && Array.isArray(d.products) ? d.products.map((p) => ({ ...p, anywhere: true })) : [])));
const getJson = (url) => fetch(url, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
function milesBetween(a, b) {
  const R = 3958.8, r = (d) => (d * Math.PI) / 180;
  const x = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
// Loading (Dec 4): the wishlist pages' grey placeholder cards (share.css .sk / .sk-card, gentle pulse; still for
// reduced motion) until the ZIP's gifts arrive. Charities get white cards with grey bars.
function showGuideSkeleton() {
  const grid = $("#gGrid");
  grid.textContent = "";
  grid.classList.toggle("g-charities", G.tab === "charities");
  stopPager();
  for (let n = 0; n < 8; n++) grid.append(skCard());
}
function skCard() {
  const bar = (cls) => el("div", { class: `sk ${cls}` });
  return G.tab === "charities"
    ? el("div", { class: "g-charity g-sk", "aria-hidden": "true" }, bar("sk-name"), bar("sk-desc"), bar("sk-g-btn"))
    : el("div", { class: "sk-card", "aria-hidden": "true" }, bar("sk-media"), bar("sk-name"), bar("sk-price"), bar("sk-desc"));
}

// Phones froze with every gift on the page at once (Anywhere = ~4,800 cards, each pulsing while its photo
// loaded). Cards now come 36 at a time: skeleton cards sit at the end, and the next batch is added well before
// you scroll to them (1,200px ahead), so scrolling never stops.
const PAGE = 36;
function stopPager() { if (G.pager) { G.pager.disconnect(); G.pager = null; } }
function pagedCards(grid, list, make) {
  stopPager();
  let i = 0;
  const sks = [];
  const more = () => {
    const frag = document.createDocumentFragment();
    list.slice(i, i + PAGE).forEach((x) => frag.append(make(x)));
    i += PAGE;
    if (sks.length) sks[0].before(frag); else grid.append(frag);
    if (i >= list.length) { sks.forEach((n) => n.remove()); stopPager(); return; }
    if (!sks.length) { for (let n = 0; n < 4; n++) sks.push(skCard()); grid.append(...sks); }
    G.pager.unobserve(sks[0]); G.pager.observe(sks[0]); // re-check: on a tall screen it may still be in view
  };
  G.pager = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) more(); }, { rootMargin: "1200px 0px" });
  const pager = G.pager;
  more();
  if (G.pager !== pager) pager.disconnect();
}

// Smaller photos for the grid (most are Shopify, about 4× lighter at 600px). The full photo is kept for wishlists.
function gridImage(url) {
  try {
    const u = new URL(url);
    if (u.hostname === "cdn.shopify.com" || u.pathname.includes("/cdn/shop/")) u.searchParams.set("width", "600");
    else if (u.hostname.endsWith("squarespace-cdn.com")) u.searchParams.set("format", "750w");
    else return url;
    return u.toString();
  } catch (e) { return url; }
}
async function loadZip(zip) {
  G.zip = zip;
  saveUrl();
  note("");
  showGuideSkeleton();
  $("#gGrid").setAttribute("aria-busy", "true");
  cache.index = cache.index || await getJson("guide/index.json");
  const entry = zip && cache.index && cache.index.zips && cache.index.zips[zip];
  let region = null, charities = [];
  if (entry) {
    const [r, lat, lon] = entry;
    [region, charities] = await Promise.all([cache.regions[r] || getJson(`guide/${r}.json`), getJson(`guide/charities/${zip}.json`)]);
    if (region) { cache.regions[r] = region; region.at = { lat, lon }; }
  }
  // "Anywhere" (333 KB) only when it's needed: no ZIP, a ZIP we don't cover, Anywhere picked, or thin local results.
  const thin = region && region.products.filter((p) => milesBetween(region.at, p) <= MILES[MILES.length - 1]).length < 12;
  const anywhere = (!region || thin || (G.anywhere && G.milesChosen)) ? await loadAnywhere() : [];
  $("#gGrid").removeAttribute("aria-busy");
  if (zip !== G.zip) return; // another ZIP was typed meanwhile
  if (zip) { try { localStorage.setItem(GUIDE_ZIP_KEY, zip); } catch (e) {} }
  const sel = $("#gMiles");
  $(".g-lead").textContent = zip
    ? "Gifts from independent shops near you, and local groups to give to. Add anything to your wishlist."
    : "Gifts from independent shops that ship to you. Enter your ZIP code to see shops near you.";
  let products = [], widened = "";
  if (region) {
    const here = region.at;
    products = region.products
      .map((p) => ({ ...p, miles: Math.round(milesBetween(here, p) * 10) / 10 }))
      .filter((p) => p.miles <= MILES[MILES.length - 1]);
    const within = (m) => products.filter((p) => p.miles <= m + 0.05).length;
    if (!G.milesChosen || G.anywhere) {
      // The smallest distance with a dozen gifts; past 10 miles it widens to 25 and says so (Figma "Few shops nearby").
      G.miles = MILES.filter((m) => m <= NEAR_MAX).find((m) => within(m) >= 12) || MILES[MILES.length - 1];
      if (G.miles > NEAR_MAX) widened = within(NEAR_MAX)
        ? `Only a few gifts within ${NEAR_MAX} miles of ${zip}, so we're showing shops up to ${MILES[MILES.length - 1]} miles away.`
        : `Nothing within ${NEAR_MAX} miles of ${zip}, so we're showing the closest shops (up to ${MILES[MILES.length - 1]} miles away).`;
      G.anywhere = false;
    }
  } else {
    G.anywhere = true;
    if (zip) widened = `We don't have shops near ${zip} yet, so here are independent shops that ship anywhere.`;
  }
  G.data = { zip, region: region && region.region, made: (region && region.made) || "", products, anywhere, charities: Array.isArray(charities) ? charities : [] };
  G.widened = widened;
  sel.value = G.anywhere ? "any" : String(G.miles);
  const day = G.data.made ? new Date(G.data.made).toLocaleDateString(undefined, { month: "long", day: "numeric" }) : "";
  $("#gSource").textContent = region
    ? `Shops from OpenStreetMap and their own online stores; charities from the IRS list of public charities in ${zip}${day ? `. Updated ${day}` : ""}. Chains left out. No Amazon, ever.`
    : "Independent shops and their own online stores; “ships from” comes from each shop's store settings. Chains left out. No Amazon, ever.";
  renderGuide();
}
// Descriptions for one region, fetched once (only needed when a gift is added).
async function descFor(url) {
  for (const r of [G.data && G.data.region, "anywhere"].filter(Boolean)) {
    if (!cache.desc[r]) cache.desc[r] = getJson(`guide/${r}-desc.json`);
    const d = await cache.desc[r];
    if (d && d[url]) return d[url];
  }
  return null;
}

function note(text, zipLink = null) {
  const n = $("#gNote");
  n.textContent = text;
  n.hidden = !text;
  if (zipLink) {
    const b = el("button", { type: "button", class: "text-link inline", text: `See ${zipLink}` });
    b.onclick = () => { $("#gZip").value = zipLink; loadZip(zipLink); };
    n.append(" ", b);
  }
}

// ---------- filters (price + sort by price; Sean, Dec 3) ----------
function buildFilters() {
  const pop = el("div", { id: "gFilters", class: "g-pop", role: "dialog", "aria-label": "Filters", hidden: true });
  const priceRow = el("div", { class: "g-chips" });
  for (const p of PRICES) {
    const b = el("button", { type: "button", class: "g-chip", "aria-pressed": "false", text: p.label });
    b.dataset.id = p.id;
    b.onclick = () => { G.prices.has(p.id) ? G.prices.delete(p.id) : G.prices.add(p.id); syncFilters(); renderGuide(); };
    priceRow.append(b);
  }
  const sortRow = el("div", { class: "g-chips" });
  for (const [id, label] of [["low", "Low to high"], ["high", "High to low"]]) {
    const b = el("button", { type: "button", class: "g-chip", "aria-pressed": "false", text: label });
    b.dataset.sort = id;
    b.onclick = () => { G.sort = G.sort === id ? "" : id; syncFilters(); renderGuide(); };
    sortRow.append(b);
  }
  const clear = el("button", { type: "button", class: "text-link", text: "Clear all" });
  clear.onclick = () => { G.prices.clear(); G.sort = ""; syncFilters(); renderGuide(); };
  const show = el("button", { type: "button", id: "gShow", class: "btn-save" });
  show.onclick = () => { closeFilters(); $("#gFilterBtn").focus(); };
  pop.append(
    el("p", { class: "g-pop-h", text: "Price" }), priceRow,
    el("p", { class: "g-pop-h", text: "Sort by price" }), sortRow,
    el("div", { class: "g-pop-foot" }, clear, show));
  return pop;
}
function openFilters() {
  syncFilters();
  $("#gFilters").hidden = false;
  $("#gFilterBtn").setAttribute("aria-expanded", "true");
  const first = $("#gFilters .g-chip");
  if (first) first.focus();
}
function closeFilters() {
  const p = $("#gFilters");
  if (!p || p.hidden) return;
  p.hidden = true;
  $("#gFilterBtn").setAttribute("aria-expanded", "false");
}
function syncFilters() {
  for (const b of document.querySelectorAll("#gFilters .g-chip")) {
    const on = b.dataset.id ? G.prices.has(b.dataset.id) : G.sort === b.dataset.sort;
    b.setAttribute("aria-pressed", on ? "true" : "false");
  }
  const n = G.prices.size + (G.sort ? 1 : 0);
  const c = $("#gFilterCount");
  c.textContent = n ? String(n) : "";
  c.hidden = !n;
  $("#gFilterBtn").setAttribute("aria-label", n ? `Filters (${n} on)` : "Filters");
  const count = G.data ? shownProducts(true).length : 0;
  $("#gShow").textContent = `Show ${count} gift${count === 1 ? "" : "s"}`;
}

// ---------- render ----------
function shownProducts(ignoreCat = false) {
  let list = G.anywhere ? [...(G.data.anywhere || [])] : (G.data.products || []).filter((p) => p.miles <= G.miles + 0.05);
  if (!ignoreCat && G.cat !== "All") list = list.filter((p) => p.category === G.cat);
  if (G.prices.size) {
    const ranges = PRICES.filter((r) => G.prices.has(r.id));
    list = list.filter((p) => p.price != null && ranges.some((r) => p.price >= r.min && p.price < r.max));
  }
  const byPrice = (a, b) => ((a.price ?? Infinity) - (b.price ?? Infinity));
  if (G.sort === "low") list.sort(byPrice);
  else if (G.sort === "high") list.sort((a, b) => -byPrice(a, b));
  else list = mixShops(list);
  return list;
}

// Closest shops first, but take turns: one product from each shop, then the next round (so one shop
// with many products doesn't fill the first rows).
function mixShops(list) {
  const byShop = new Map();
  // "Anywhere" has no distance: shops in a shuffled order that changes once a day (fresh, but steady while browsing).
  const day = new Date().toISOString().slice(0, 10);
  const shuffle = (name) => { let h = 2166136261; for (const ch of day + name) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; };
  const order = (p) => (p.miles != null ? p.miles : shuffle(p.shop));
  for (const p of [...list].sort((a, b) => order(a) - order(b) || a.shop.localeCompare(b.shop))) {
    if (!byShop.has(p.shop)) byShop.set(p.shop, []);
    byShop.get(p.shop).push(p);
  }
  const queues = [...byShop.values()], out = [];
  while (queues.some((q) => q.length)) for (const q of queues) if (q.length) out.push(q.shift());
  return out;
}

const allProducts = () => [...((G.data && G.data.products) || []), ...((G.data && G.data.anywhere) || [])];

function renderGuide() {
  if (!G.data) return;
  const grid = $("#gGrid");
  stopPager();
  grid.textContent = "";
  grid.setAttribute("aria-labelledby", `gTab-${G.tab}`);
  grid.classList.toggle("g-charities", G.tab === "charities");
  if (G.tab === "shopping") {
    const present = new Set(((G.anywhere ? G.data.anywhere : G.data.products) || []).map((p) => p.category));
    renderCats([...PRODUCT_ORDER.filter((c) => present.has(c)), ...[...present].filter((c) => !PRODUCT_ORDER.includes(c)).sort()]);
    const list = shownProducts();
    syncFilters();
    note(G.widened || "");
    pagedCards(grid, list, productCard);
    // Thin local results: independent shops that ship anywhere fill the rest (Figma "Few shops nearby").
    let extra = [];
    if (!G.anywhere && list.length < 12) {
      const local = new Set(list.map((p) => p.shop));
      G.anywhere = true; extra = shownProducts().filter((p) => !local.has(p.shop)).slice(0, 24); G.anywhere = false;
      if (extra.length) {
        grid.append(el("h2", { class: "g-section-h", text: "Independent shops that ship to you" }));
        extra.forEach((p) => grid.append(productCard(p)));
      }
    }
    if (!list.length && !extra.length) note(G.prices.size || G.cat !== "All" ? "No gifts match. Try another category or price." : "No gifts found yet. Try another ZIP code or Anywhere.");
  } else {
    const causes = [...new Set((G.data.charities || []).map((c) => c.cause))].sort();
    renderCats(causes);
    const list = (G.data.charities || []).filter((c) => G.cat === "All" || c.cause === G.cat);
    if (!list.length) { note(!G.zip ? "Enter your ZIP code to see local groups to give to." : `No local groups found for ${G.zip} yet.`); return; }
    note("");
    pagedCards(grid, list, charityCard);
  }
}

function renderCats(names) {
  const nav = $("#gCats");
  nav.textContent = "";
  if (!names.length) return;
  if (!["All", ...names].includes(G.cat)) G.cat = "All";
  for (const name of ["All", ...names]) {
    const b = el("button", { type: "button", class: "g-cat", text: name });
    if (name === G.cat) b.setAttribute("aria-current", "true");
    b.onclick = () => { G.cat = name; renderGuide(); const again = [...document.querySelectorAll(".g-cat")].find((x) => x.textContent === name); if (again) again.focus(); };
    nav.append(b);
  }
}

// Product card: photo (opens the product), hover overlay with the shop ↗ and "+ Add to wishlist",
// ✓ once added; touch screens get a button under the details instead.
function productCard(p) {
  const key = productKey(p);
  const added = G.onList.has(key);
  const node = el("article", { class: "card g-card" + (added ? " added" : "") });
  node.dataset.key = key;
  const media = el("div", { class: "media" });
  const a = el("a", { class: "media-link", href: p.url, target: "_blank", rel: "noopener noreferrer", title: `Open on ${p.shop}`, "aria-label": `${p.name} at ${p.shop} (opens in a new tab)` });
  const img = el("img", { class: "img", alt: "", loading: "lazy", decoding: "async", referrerpolicy: "no-referrer" });
  media.classList.add("loading"); // grey pulse until the photo arrives, then it fades in (same as wishlist cards)
  img.onload = () => { fitPhoto(img); media.classList.remove("loading"); }; // tile takes the photo's shape, like wishlist cards (share.js)
  img.onerror = () => { if (img.src !== p.image) { img.src = p.image; return; } media.classList.remove("loading"); img.remove(); a.append(el("span", { class: "noimg" }, el("span", { class: "noimg-store", text: p.shop }))); };
  img.src = gridImage(p.image);
  a.append(img);
  const ov = el("div", { class: "overlay" }, el("div", { class: "ov-bottom" }, el("span", { class: "ov-store", text: `${p.shop} ↗` })));
  media.append(a, ov);
  if (added) {
    const chk = el("button", { type: "button", class: "ov-btn g-check", title: "Remove from wishlist", "aria-label": `Remove ${p.name} from your wishlist` }, svgIcon("check"));
    chk.onclick = () => removeFromList(key);
    media.append(chk);
  } else {
    const add = el("button", { type: "button", class: "g-add", "aria-label": `Add ${p.name} to your wishlist`, text: "+ Add to wishlist" });
    add.onclick = () => addToList(key);
    media.append(add);
  }
  const name = el("a", { class: "g-name", href: p.url, target: "_blank", rel: "noopener noreferrer", text: p.name, title: p.name });
  const txt = el("div", { class: "g-txt" }, name,
    p.price != null ? el("div", { class: "g-price", text: money(p.price, p.currency) }) : null,
    shopMeta(p));
  node.append(media, txt, rowButton(key, p.name, added));
  return node;
}

// The shop's name links to its own website (new tab; Sean, Dec 4); then distance or where it ships from.
function shopMeta(p) {
  let home = ""; try { home = new URL(p.url).origin + "/"; } catch (e) {}
  const name = home
    ? el("a", { class: "g-shop", href: home, target: "_blank", rel: "noopener noreferrer", text: p.shop, title: `${p.shop} (opens in a new tab)` })
    : document.createTextNode(p.shop);
  const rest = p.miles != null ? ` · ${milesText(p.miles)}` : p.from ? ` · Ships from ${p.from}` : "";
  return el("div", { class: "g-meta" }, name, rest);
}

// Charity (Figma "Give · computer", Sean Dec 3): just the name and what they do. Donate + Add to wishlist
// show on hover / keyboard focus on computers (and stay once it's on your wishlist); always shown on touch.
// Donate goes to the group's own donation page when the data has one (c.donate); otherwise "About ↗".
function charityCard(c) {
  const key = charityKey(c);
  const added = G.onList.has(key);
  const node = el("article", { class: "g-charity" + (added ? " added" : "") });
  node.dataset.key = key;
  const more = c.donate
    ? el("a", { class: "text-link", href: c.donate, target: "_blank", rel: "noopener noreferrer", text: "Donate", "aria-label": `Donate to ${c.name} (opens in a new tab)` })
    : el("a", { class: "text-link", href: c.link, target: "_blank", rel: "noopener noreferrer", text: "About ↗", "aria-label": `About ${c.name} (opens in a new tab)` });
  node.append(el("h2", { class: "g-charity-name", text: c.name }));
  // One grey line: cause · street (Dec 3). A description goes under it if the data ever has one.
  const street = (c.address || "").split(",")[0].trim();
  node.append(el("p", { class: "g-meta g-charity-meta", text: [c.cause, street].filter(Boolean).join(" · ") }));
  if (c.description) node.append(el("p", { class: "g-charity-desc", text: c.description }));
  node.append(el("div", { class: "g-charity-row" }, more, rowButton(key, c.name, added, true)));
  return node;
}

function rowButton(key, name, added, always = false) {
  const b = el("button", { type: "button", class: "g-row-btn" + (always ? " always" : "") + (added ? " on" : ""), "aria-pressed": added ? "true" : "false" });
  b.textContent = added ? "✓ On your wishlist" : "+ Add to wishlist";
  b.setAttribute("aria-label", added ? `${name} is on your wishlist. Remove it` : `Add ${name} to your wishlist`);
  b.onclick = () => (G.onList.has(key) ? removeFromList(key) : addToList(key));
  return b;
}

function redrawCard(key) {
  const old = document.querySelector(`[data-key="${CSS.escape(key)}"]`);
  if (!old) return;
  const p = G.tab === "shopping" ? allProducts().find((x) => productKey(x) === key) : null;
  const c = G.tab === "charities" ? (G.data.charities || []).find((x) => charityKey(x) === key) : null;
  const hadFocus = old.contains(document.activeElement) ? (document.activeElement.classList.contains("g-row-btn") ? ".g-row-btn" : ".g-check, .g-add") : null;
  const fresh = p ? productCard(p) : c ? charityCard(c) : null;
  if (!fresh) return;
  old.replaceWith(fresh);
  if (hadFocus) { const f = fresh.querySelector(hadFocus); if (f) f.focus(); }
}

// ---------- your wishlist ----------
async function loadMine() {
  if (!NFAAuth.user()) return;
  try {
    const link = await rpc("my_list_link", {});
    if (!link || !link.slug) return;
    await useList(link.slug);
  } catch (e) {}
}
async function useList(slug) {
  const t = await rpc("my_edit_link", { p_slug: slug });
  if (!t || !t.token) throw new Error("no token");
  G.mine = { slug, token: t.token };
  setNavMine(`./?list=${encodeURIComponent(slug)}`);
  const data = await rpc("owner_list", { p_slug: slug, p_token: t.token });
  const items = (data && Array.isArray(data.items)) ? data.items : [];
  G.minPos = Math.min(0, ...items.map((i) => Number(i.position) || 0));
  G.onList.clear();
  for (const it of items) {
    if (!it.url) continue;
    if (/^Donation to /.test(it.name || "")) G.onList.set("c:" + it.url, it.id);
    else G.onList.set("p:" + it.url, it.id);
  }
  if (G.data) renderGuide();
}
async function ensureList() {
  if (G.mine) return G.mine;
  const r = await rpc("start_my_list", {}); // makes your list, or returns the one you have (one per person)
  if (!r || !r.slug) throw new Error("no list");
  await useList(r.slug);
  return G.mine;
}

function itemFor(key) {
  const now = new Date().toISOString();
  const base = { id: crypto.randomUUID(), position: G.minPos - 1, saved_at: now, amazon_blocked: false, owned: false, quantity: 1 };
  if (key.startsWith("p:")) {
    const p = allProducts().find((x) => productKey(x) === key);
    if (!p) return null;
    return { ...base, name: p.name, description: p.description || null, url: p.url, store: hostOf(p.url) || p.shop, image: p.image || null,
      price: p.price, saved_price: p.price, currency: p.price == null ? null : (p.currency || "USD"), price_label: null };
  }
  const c = (G.data.charities || []).find((x) => charityKey(x) === key);
  if (!c) return null;
  const city = (c.address || "").split(",").pop().trim();
  return { ...base, name: `Donation to ${c.name}`, description: `A gift in my name to ${c.name} (${c.cause.toLowerCase()}), a local group${city ? ` in ${city}` : ""}.`,
    url: c.link, store: hostOf(c.link), image: null, price: null, saved_price: null, currency: null, price_label: "Any amount" };
}

async function addToList(key) {
  if (G.busy.has(key)) return;
  if (!NFAAuth.user()) { askSignIn(key); return; }
  const item = itemFor(key);
  if (!item) return;
  G.busy.add(key);
  try {
    if (key.startsWith("p:") && !item.description) item.description = await descFor(item.url); // shop's text, plain
    const mine = await ensureList();
    const ok = await rpc("owner_restore_item", { p_slug: mine.slug, p_token: mine.token, p_item: item });
    if (!ok) throw new Error("not saved");
    G.onList.set(key, item.id);
    G.minPos = item.position;
    redrawCard(key);
    toast("Added to your wishlist.", () => removeFromList(key, true));
  } catch (e) {
    toast("Couldn't add that. Check your connection and try again.");
  } finally { G.busy.delete(key); }
}

async function removeFromList(key, quiet = false) {
  const id = G.onList.get(key);
  if (!id || !G.mine || G.busy.has(key)) return;
  G.busy.add(key);
  try {
    const row = await rpc("owner_delete_item", { p_slug: G.mine.slug, p_token: G.mine.token, p_item_id: id });
    G.onList.delete(key);
    redrawCard(key);
    if (!quiet) toast("Removed from your wishlist.", async () => {
      try {
        if (row && await rpc("owner_restore_item", { p_slug: G.mine.slug, p_token: G.mine.token, p_item: row })) { G.onList.set(key, row.id); redrawCard(key); }
      } catch (e) { toast("Couldn't undo. Try again."); }
    });
  } catch (e) {
    toast("Couldn't remove that. Try again.");
  } finally { G.busy.delete(key); }
}

// Signed out: a small card to sign in (Google or email). The gift is added once you're back.
function askSignIn(key) {
  try { sessionStorage.setItem(GUIDE_PENDING, JSON.stringify({ key, zip: G.zip })); } catch (e) {}
  let card = $("#gSignIn");
  if (!card) {
    const close = el("button", { type: "button", class: "icon g-signin-x", "aria-label": "Close", text: "✕" });
    const email = el("button", { type: "button", class: "text-link", text: "Sign in with email" });
    const google = el("button", { type: "button", class: "btn-save", text: "Sign in with Google" });
    card = el("div", { id: "gSignIn", class: "g-signin", role: "dialog", "aria-modal": "true", "aria-labelledby": "gSignInTitle" },
      el("div", { class: "g-signin-card" }, close,
        el("p", { id: "gSignInTitle", class: "gate-title", text: "Start your wishlist" }),
        el("p", { class: "g-signin-text", text: "Sign in to save this gift to your wishlist. It's free, and friends and family never need an account." }),
        el("div", { class: "g-signin-actions" }, email, google)));
    const done = () => { card.hidden = true; try { sessionStorage.removeItem(GUIDE_PENDING); } catch (e) {} };
    close.onclick = done;
    card.addEventListener("click", (e) => { if (e.target === card) done(); });
    card.addEventListener("keydown", (e) => { if (e.key === "Escape") done(); });
    google.onclick = () => NFAAuth.signIn();
    email.onclick = () => { card.hidden = true; openEmail({ after: () => location.reload() }); };
    document.body.append(card);
  }
  card.hidden = false;
  $(".btn-save", card).focus();
}

async function resumePendingAdd() {
  let p = null;
  try { p = JSON.parse(sessionStorage.getItem(GUIDE_PENDING) || "null"); sessionStorage.removeItem(GUIDE_PENDING); } catch (e) {}
  if (!p || !p.key || !NFAAuth.user()) return;
  for (let i = 0; i < 40 && !G.data; i++) await new Promise((r) => setTimeout(r, 100)); // wait for the guide data
  if (G.data && !G.onList.has(p.key)) addToList(p.key);
}

// ---------- global nav: Local gift guide · My wishlist (Dec 3; Figma "Gift guide (Dec 3)") ----------
// Shown on the home page, the guide, Start your wishlist and your own list; not on someone else's list
// or in Preview. "My wishlist" opens your list, or Start your wishlist when you don't have one yet.
function setupNav(current) {
  const nav = $("#nav");
  if (!nav) return;
  nav.hidden = false;
  document.body.classList.add("has-nav");
  $("#navGuide").toggleAttribute("aria-current", current === "guide");
  if (current === "guide") $("#navGuide").setAttribute("aria-current", "page");
  $("#navMine").toggleAttribute("aria-current", current === "mine");
  if (current === "mine") { $("#navMine").setAttribute("aria-current", "page"); $("#navMine").href = location.pathname + location.search; return; }
  setNavMine("./?start");
  if (NFAAuth.user()) rpc("my_list_link", {}).then((m) => { if (m && m.slug) setNavMine(`./?list=${encodeURIComponent(m.slug)}`); }).catch(() => {});
}
function setNavMine(href) { const a = $("#navMine"); if (a && a.getAttribute("aria-current") !== "page") a.href = href; }
