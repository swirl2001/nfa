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
  if (!/^\d{5}$/.test(zip)) zip = GUIDE_DEFAULT_ZIP;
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
  const zipIn = el("input", { id: "gZip", class: "g-zip-in", type: "text", inputmode: "numeric", autocomplete: "postal-code", maxlength: "5", "aria-label": "ZIP code" });
  const zipBox = el("label", { class: "g-zip" }, svgIcon("pin"), zipIn);
  zipIn.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); zipChanged(); } });
  zipIn.addEventListener("change", zipChanged);
  zipIn.addEventListener("input", () => { zipIn.value = zipIn.value.replace(/\D/g, "").slice(0, 5); if (zipIn.value.length === 5) zipChanged(); });
  const dist = el("select", { id: "gMiles", class: "g-select", "aria-label": "Distance" });
  for (const m of [0.5, 1, 2, 5, 10]) dist.append(el("option", { value: String(m), text: `Within ${m === 0.5 ? "½" : m} mile${m > 1 ? "s" : ""}` }));
  dist.value = "1"; // the options are fixed, so they show while the data loads
  dist.onchange = () => { G.miles = Number(dist.value); G.milesChosen = true; renderGuide(); };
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

  const pop = buildFilters();
  const grid = el("section", { id: "gGrid", class: "grid g-grid", role: "tabpanel", "aria-live": "polite" });
  const note = el("p", { id: "gNote", class: "state g-note", hidden: true });
  const src = el("p", { id: "gSource", class: "g-source" });
  box.append(head, controls, el("div", { class: "g-cat-wrap" }, catRow, pop), note, grid, src);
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
const MILES = [0.5, 1, 2, 5, 10];
const cache = { index: null, regions: {}, desc: {} };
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
  const bar = (cls) => el("div", { class: `sk ${cls}` });
  for (let n = 0; n < 8; n++) {
    grid.append(G.tab === "charities"
      ? el("div", { class: "g-charity g-sk", "aria-hidden": "true" }, bar("sk-name"), bar("sk-desc"), bar("sk-g-btn"))
      : el("div", { class: "sk-card", "aria-hidden": "true" }, bar("sk-media"), bar("sk-name"), bar("sk-price"), bar("sk-desc")));
  }
}
async function loadZip(zip) {
  G.zip = zip;
  saveUrl();
  note("");
  showGuideSkeleton();
  $("#gGrid").setAttribute("aria-busy", "true");
  cache.index = cache.index || await getJson("guide/index.json");
  const entry = cache.index && cache.index.zips && cache.index.zips[zip];
  let region = null, charities = [];
  if (entry) {
    const [r, lat, lon] = entry;
    [region, charities] = await Promise.all([cache.regions[r] || getJson(`guide/${r}.json`), getJson(`guide/charities/${zip}.json`)]);
    if (region) { cache.regions[r] = region; region.at = { lat, lon }; }
  }
  $("#gGrid").removeAttribute("aria-busy");
  if (zip !== G.zip) return; // another ZIP was typed meanwhile
  if (!region) {
    G.data = null;
    $("#gGrid").textContent = "";
    renderCats([]);
    $("#gSource").textContent = "";
    note(`The guide doesn't cover ${zip} yet. It starts with the San Francisco Bay Area; more places soon.`, GUIDE_DEFAULT_ZIP);
    return;
  }
  try { localStorage.setItem(GUIDE_ZIP_KEY, zip); } catch (e) {}
  const here = region.at;
  const products = region.products
    .map((p) => ({ ...p, miles: Math.round(milesBetween(here, p) * 10) / 10 }))
    .filter((p) => p.miles <= MILES[MILES.length - 1]);
  G.data = { zip, region: region.region, made: region.made, products, charities: Array.isArray(charities) ? charities : [] };
  const sel = $("#gMiles");
  // First visit: the smallest distance with a dozen or more gifts (outer neighborhoods have fewer shops close by).
  if (!G.milesChosen) G.miles = MILES.find((m) => products.filter((p) => p.miles <= m + 0.05).length >= 12) || MILES[MILES.length - 1];
  sel.value = String(G.miles);
  const day = region.made ? new Date(region.made).toLocaleDateString(undefined, { month: "long", day: "numeric" }) : "";
  $("#gSource").textContent = `Shops from OpenStreetMap and their own online stores; charities from the IRS list of public charities in ${zip}${day ? `. Updated ${day}` : ""}. Chains left out. No Amazon, ever.`;
  renderGuide();
}
// Descriptions for one region, fetched once (only needed when a gift is added).
async function descFor(url) {
  const r = G.data && G.data.region;
  if (!r) return null;
  if (!cache.desc[r]) cache.desc[r] = getJson(`guide/${r}-desc.json`);
  const d = await cache.desc[r];
  return (d && d[url]) || null;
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
  let list = (G.data.products || []).filter((p) => p.miles <= G.miles + 0.05);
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
  for (const p of [...list].sort((a, b) => a.miles - b.miles || a.shop.localeCompare(b.shop))) {
    if (!byShop.has(p.shop)) byShop.set(p.shop, []);
    byShop.get(p.shop).push(p);
  }
  const queues = [...byShop.values()], out = [];
  while (queues.some((q) => q.length)) for (const q of queues) if (q.length) out.push(q.shift());
  return out;
}

function renderGuide() {
  if (!G.data) return;
  const grid = $("#gGrid");
  grid.textContent = "";
  grid.setAttribute("aria-labelledby", `gTab-${G.tab}`);
  grid.classList.toggle("g-charities", G.tab === "charities");
  if (G.tab === "shopping") {
    const present = new Set((G.data.products || []).map((p) => p.category));
    renderCats([...PRODUCT_ORDER.filter((c) => present.has(c)), ...[...present].filter((c) => !PRODUCT_ORDER.includes(c)).sort()]);
    const list = shownProducts();
    syncFilters();
    if (!list.length) { note(G.prices.size || G.cat !== "All" ? "No gifts match. Try another category or price." : "No online shops found this close. Try a wider distance."); return; }
    note("");
    list.forEach((p) => grid.append(productCard(p)));
  } else {
    const causes = [...new Set((G.data.charities || []).map((c) => c.cause))].sort();
    renderCats(causes);
    const list = (G.data.charities || []).filter((c) => G.cat === "All" || c.cause === G.cat);
    if (!list.length) { note("No local groups found for this ZIP yet."); return; }
    note("");
    list.forEach((c) => grid.append(charityCard(c)));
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
  img.onload = () => media.classList.remove("loading");
  img.onerror = () => { media.classList.remove("loading"); img.remove(); a.append(el("span", { class: "noimg" }, el("span", { class: "noimg-store", text: p.shop }))); };
  img.src = p.image;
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
    el("div", { class: "g-meta", text: `${p.shop} · ${milesText(p.miles)}` }));
  node.append(media, txt, rowButton(key, p.name, added));
  return node;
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
  const p = G.tab === "shopping" ? (G.data.products || []).find((x) => productKey(x) === key) : null;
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
    const p = (G.data.products || []).find((x) => productKey(x) === key);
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
