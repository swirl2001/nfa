// NFA Wishlist share page.
//   Friends:  ?list=<slug>                → view + one-click "Mark as gifted" (undo only from the same
//                                            browser); no ⋯ menu (the photo opens the shop); after visiting a
//                                            store page, coming back asks "Did you buy …?"
//   Owner:    ?list=<slug>&edit=<token>   → same cards as the extension: 🗑 with Undo, ⋯ menu,
//                                            click-to-edit name/description/price, drag to reorder,
//                                            share button + list menu. Never any claim info.
//   Legacy:   ?list=<slug>&view=me        → read-only owner view (claims hidden)
// Never uses innerHTML: names, descriptions and links come from other websites.
//   Preview:  owner link + &preview=1      → "Preview & manage": the friends and family view, plus a Show gifted
//                                            toggle (spoiler warning first) and Edit → Undo on gifted items
//                                            (migration 012, owner_* calls with the edit token).
// Hard rules: no Amazon links/images (amazon.js), plain store links only (no affiliate tags),
// the owner sees gift marks only by choosing to (Preview & manage), and never who marked them.

if (location.hostname === "www.nfawishlist.com") location.replace("https://nfawishlist.com" + location.pathname + location.search);
const $ = (s, el = document) => el.querySelector(s);
// Read from the address bar in readParams() (again after a Google sign-in returns here).
let params, slug, editToken, isEdit, viewOnlyOwner;
let ownerSignedIn = true;  // false: this list's owner hasn't signed in with Google, so it can't be shared yet (migration 011)
let signedInOwner = false; // signed in with Google and this is their list: edit mode, token kept in memory only
let preview = false;       // owner's Preview & manage: friends and family view, isEdit off, editToken kept
let showGifted = false;    // preview: show what's been gifted (off every time the page opens)
let managing = false;      // preview: Edit on → Undo under every gifted item
function readParams() {
  params = new URLSearchParams(location.search);
  slug = (params.get("list") || "").trim();
  editToken = (params.get("edit") || "").trim();
  isEdit = /^[0-9a-f]{32,128}$/i.test(editToken);
  viewOnlyOwner = params.get("view") === "me";
}
readParams();
// Footer "Report a problem" on a list page carries the friends link (never the edit code) (Dec 8).
if (slug && /^[A-Za-z0-9_-]+$/.test(slug) && document.getElementById("footReport")) {
  document.getElementById("footReport").href = "report?url=" + encodeURIComponent(`${location.origin}/?list=${slug}`);
}
let items = [];          // current items (owner: with position)
let listTitle = "";

// ---------- server ----------

async function rpc(fn, args, anon = false) {
  const headers = { apikey: NFA_CONFIG.supabaseKey, "Content-Type": "application/json" };
  const tok = anon ? null : await NFAAuth.token(); // signed in with Google: the server knows who's asking
  if (tok) headers.Authorization = `Bearer ${tok}`;
  const res = await fetch(`${NFA_CONFIG.supabaseUrl}/rest/v1/rpc/${fn}`, {
    method: "POST", headers, body: JSON.stringify(args),
  });
  // A sign-in the server no longer accepts must never block the list: forget it and ask again as a guest.
  if (res.status === 401 && tok) { NFAAuth.forget(); return rpc(fn, args, true); }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data && data.message) || `HTTP ${res.status}`);
  if (LIST_CHANGES.test(fn)) tellExtension();
  return data;
}
// Your list changed here: tell the NFA extension in this browser, so its popup / side panel syncs now instead of
// at its next 30-second check (Dec 3). Only "it changed", nothing else; several changes in a row send one note.
const LIST_CHANGES = /^owner_(update_item|delete_item|restore_item|rename_list|set_hidden|set_owned|set_details|clear_gifted|mark_gifted)$/;
let tellTimer = 0;
function tellExtension() {
  clearTimeout(tellTimer);
  tellTimer = setTimeout(() => {
    const rt = window.chrome && chrome.runtime && chrome.runtime.sendMessage ? chrome.runtime : null;
    if (!rt) return;
    for (const id of NFA_CONFIG.extensionIds || []) {
      try { rt.sendMessage(id, { type: "nfa-changed" }, () => { void chrome.runtime.lastError; }); } catch (e) {}
    }
  }, 300);
}
const ownerRpc = (fn, extra) => rpc(fn, { p_slug: slug, p_token: editToken, ...extra });

// ---------- helpers ----------

const isWebLink = (u) => { try { return /^https?:$/.test(new URL(u).protocol); } catch (e) { return false; } };
const shopLink = (it) => (it.url && isWebLink(it.url) && !nfaIsAmazon(it.url) ? it.url : "");
const imageLink = (it) => (it.image && isWebLink(it.image) && !nfaIsAmazon(it.image) ? it.image : "");
const friendsUrl = () => `${location.origin}${location.pathname}?list=${encodeURIComponent(slug)}`;

function money(price, currency) {
  if (price == null || price === "") return "";
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency: currency || "USD" }).format(price); }
  catch (e) { return `${currency || "$"} ${Number(price).toFixed(2)}`; }
}
function parseMoney(text) {
  let s = text.replace(/[^0-9.,]/g, "");
  if (!s) return undefined;
  if (s.includes(",") && s.includes(".")) s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (s.includes(",")) s = /,\d{2}$/.test(s) ? s.replace(",", ".") : s.replace(/,/g, "");
  const n = parseFloat(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : undefined;
}

// ---------- toast ----------

// opts.sticky: stays until closed (no timer). opts.url: shown under the message, selectable, with a copy button.
function toast(msg, onUndo = null, opts = {}) {
  const t = $("#toast");
  $(".toast-msg", t).textContent = msg;
  const undo = $(".toast-undo", t);
  undo.hidden = !onUndo;
  undo.onclick = () => { hideToast(); onUndo(); };
  t.hidden = false;
  const url = $(".toast-url", t), cp = $(".toast-copy", t);
  url.textContent = (opts.url || "").replace(/^https?:\/\//, ""); // shorter to read; the copy button copies the full link
  url.hidden = cp.hidden = !opts.url;
  cp.onclick = async () => { const ok = await copyQuiet(opts.url); $(".toast-msg", t).textContent = ok ? "Link copied." : "Couldn't copy. Select the link and copy it."; };
  t.classList.toggle("has-url", !!opts.url);
  toast.sticky = !!opts.sticky;
  toast.ms = onUndo ? 6000 : 3500;
  clearTimeout(toast.t);
  if (!toast.sticky) toast.t = setTimeout(hideToast, toast.ms);
}
// Keep the message (and its Undo) up while the pointer or keyboard focus is on it.
{
  const t = $("#toast");
  const hold = () => clearTimeout(toast.t);
  const resume = () => { if (!toast.sticky && !t.hidden && !t.matches(":hover") && !t.contains(document.activeElement)) { clearTimeout(toast.t); toast.t = setTimeout(hideToast, toast.ms || 3500); } };
  t.addEventListener("mouseenter", hold); t.addEventListener("focusin", hold);
  t.addEventListener("mouseleave", resume); t.addEventListener("focusout", () => setTimeout(resume, 0));
}
// Screen-reader-only announcement (things that appear without moving focus).
function announce(msg) { const r = $("#sr"); r.textContent = ""; setTimeout(() => { r.textContent = msg; }, 50); }
const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
function hideToast() { $("#toast").hidden = true; toast.sticky = false; clearTimeout(toast.t); }
$("#toast .toast-close").onclick = hideToast;

// Copy without a message; true if it worked.
async function copyQuiet(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", ""); ta.style.cssText = "position:fixed;left:-9999px;top:0";
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand("copy"); ta.remove();
    return ok;
  }
}
async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); return true; }
  catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", ""); ta.style.cssText = "position:fixed;left:-9999px;top:0";
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand("copy"); ta.remove();
    toast(ok ? okMsg : "Couldn't copy. Try again.");
    return ok;
  }
}
const openNewTab = (url) => window.open(url, "_blank", "noopener,noreferrer");

// ---------- ⋯ menus ----------

let menuOwner = null;
function openMenu(anchor, entries, cardNode = null) {
  const menu = $("#menu");
  if (menuOwner === anchor && !menu.hidden) return closeMenu();
  closeMenu();
  menu.textContent = "";
  entries.filter(Boolean).forEach((en) => {
    if (en.info) { const d = document.createElement("div"); d.className = "menu-info"; d.textContent = en.info; menu.appendChild(d); return; }
    if (en.sep) { const d = document.createElement("div"); d.className = "menu-sep"; d.setAttribute("role", "separator"); menu.appendChild(d); return; }
    const b = document.createElement("button");
    b.type = "button"; b.className = "menu-item"; b.setAttribute("role", "menuitem");
    const icon = $("#menuIcons").content.querySelector(`[data-icon="${en.icon}"] svg`);
    if (icon) b.appendChild(icon.cloneNode(true));
    const label = document.createElement("span"); label.textContent = en.label; b.appendChild(label);
    if (en.hint) { const h = document.createElement("span"); h.className = "menu-hint"; h.textContent = en.hint; b.appendChild(h); }
    b.tabIndex = -1;
    b.onclick = (e) => { e.stopPropagation(); closeMenu(true); en.run(); };
    menu.appendChild(b);
  });
  menu.hidden = false;
  menuOwner = anchor;
  if (cardNode) cardNode.classList.add("menu-open");
  anchor.setAttribute("aria-expanded", "true");
  const a = anchor.getBoundingClientRect(), m = menu.getBoundingClientRect();
  let top = a.bottom + 6, left = a.right - m.width;
  if (top + m.height > window.innerHeight - 8) top = a.top - m.height - 6;
  left = Math.max(8, Math.min(left, window.innerWidth - m.width - 8));
  menu.style.top = `${Math.max(8, top)}px`;
  menu.style.left = `${left}px`;
  menu.querySelector(".menu-item").focus({ preventScroll: true });
}
// returnFocus: put keyboard focus back on the ⋯ button that opened the menu.
function closeMenu(returnFocus = false) {
  $("#menu").hidden = true;
  document.querySelectorAll(".menu-open").forEach((n) => n.classList.remove("menu-open"));
  const owner = menuOwner;
  if (owner) owner.setAttribute("aria-expanded", "false");
  menuOwner = null;
  if (returnFocus && owner && owner.isConnected) owner.focus({ preventScroll: true });
}
document.addEventListener("click", (e) => { if (!e.target.closest("#menu")) closeMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#menu").hidden) { e.preventDefault(); closeMenu(true); } });
$("#menu").addEventListener("keydown", (e) => {
  const list = [...$("#menu").querySelectorAll(".menu-item")];
  const i = list.indexOf(document.activeElement);
  const go = (k) => { e.preventDefault(); list[(k + list.length) % list.length].focus(); };
  if (e.key === "ArrowDown") go(i + 1);
  else if (e.key === "ArrowUp") go(i - 1);
  else if (e.key === "Home") go(0);
  else if (e.key === "End") go(list.length - 1);
  else if (e.key === "Tab") { e.preventDefault(); closeMenu(true); }
});
window.addEventListener("scroll", () => closeMenu(), { passive: true });

// ---------- load ----------

function setState(msg, empty = false) {
  const sk = $("#skeleton"); if (sk) sk.remove(); // anything the page decides to show replaces the grey placeholders
  const eo = $("#emptyOwner"); if (eo) eo.remove(); const ss = $("#saveShopping"); if (ss) ss.remove();
  const s = $("#state");
  s.classList.remove("sr-only");
  s.textContent = msg || "";
  s.classList.toggle("empty", empty);
  s.hidden = !msg;
}
// Wrong or old list link (Dec 3; Figma "Sign-in fixes (Dec 3)" 1–2): a card with a way out instead of a
// dead-end sentence. Signed in → Open my wishlist (your list, or Start your wishlist if you have none).
// Signed out → Sign in (the Start your wishlist page: sign in, then your list).
function showNotFound() {
  setState("");
  document.title = "List not found · NFA Wishlist";
  const signedIn = !!NFAAuth.user();
  const home = el("a", { class: signedIn ? "text-link" : "btn-save", href: "./", text: "Go to the home page" });
  const body = [el("p", { class: "gate-body", text: "The link may be mistyped, or the list was deleted. Check the link with whoever sent it." })];
  let actions;
  if (signedIn) {
    const mine = el("button", { type: "button", class: "btn-save", text: "Open my wishlist" });
    mine.onclick = async () => {
      mine.disabled = true;
      const m = await rpc("my_list_link", {}).catch(() => null);
      location.assign(m && m.slug ? `${location.pathname}?list=${encodeURIComponent(m.slug)}` : `${location.pathname}?start`);
    };
    actions = [home, mine];
  } else {
    body.push(el("p", { class: "gate-body", text: "Looking for your own wishlist? Sign in to open it." }));
    actions = [el("a", { class: "text-link", href: "./?start", text: "Sign in" }), home];
  }
  const card = el("section", { id: "notFound", class: "gate not-found", "aria-labelledby": "notFoundTitle" },
    el("h1", { id: "notFoundTitle", class: "gate-title", text: "We can't find that list" }),
    ...body,
    el("div", { class: "form-actions gate-actions" }, ...actions));
  $("#state").after(card);
}
function showEmptyList() {
  if (!isEdit) { setState("Nothing on this list yet.", true); return; }
  // Owner (Dec 17, Figma "Empty list by device (Dec 17)", layout B): a paste box right in the empty card,
  // "No link? Add your own", and a "Save while you shop" card that depends on the device.
  setState("");
  const input = el("input", { id: "emptyLink", type: "url", inputmode: "url", autocomplete: "off", autocapitalize: "off", spellcheck: "false",
    placeholder: "Paste a link", "aria-label": "Link to a gift from any shop" });
  const go = () => {
    const raw = input.value.trim();
    if (!raw) { input.focus(); return; }
    let host = "";
    try { host = new URL(/^https?:\/\//i.test(raw) ? raw : "https://" + raw).hostname; } catch (e) {}
    const looksLikeLink = !/\s/.test(raw) && /\.[a-z]{2,}$/i.test(host);
    openNewItem();
    if (looksLikeLink) { $("#niLink").value = raw; fillFromLink(); }
    else { $("#niName").value = raw.slice(0, 200); $("#niName").focus(); } // typed a name instead of a link
    input.value = "";
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } });
  const addBtn = el("button", { type: "button", class: "btn-save raised", text: "Add" });
  addBtn.onclick = go;
  const own = el("button", { type: "button", class: "text-link", text: "Add your own" });
  own.onclick = () => { openNewItem(); $("#niName").focus(); };
  const empty = el("section", { class: "empty-owner", id: "emptyOwner", "aria-labelledby": "emptyOwnerTitle" },
    el("h2", { id: "emptyOwnerTitle", text: "Your list is empty" }),
    el("p", { text: "Paste a link from any shop. We fill in the photo, name and price." }),
    el("div", { class: "empty-paste" }, el("span", { class: "empty-paste-field" }, emptyIcon("link"), input), addBtn),
    el("p", { class: "empty-own" }, el("span", { text: "No link?" }), own));
  // Under the note / Add item area (Dec 9), above the tips.
  $("#details").after(empty);
  showSaveWhileShopping(empty);
}
function emptyIcon(name) {
  const svg = $("#menuIcons").content.querySelector(`[data-icon="${name}"] svg`);
  return svg ? svg.cloneNode(true) : el("span");
}
// "Save while you shop" under the empty list: iPhone/iPad → App Store; Android → coming soon;
// Chrome on a computer → Add to Chrome, or the right-click tip if the NFA extension answers; others → App Store.
async function showSaveWhileShopping(after) {
  let d;
  if (iosDevice()) d = { icon: "share-ios", title: "Save from any shop on your iPhone",
    text: "Get the NFA Wishlist app, then tap Share in Safari or any shop's app and choose NFA Wishlist. Sign in the same way and this list is in the app.", extra: appBadge() };
  else if (androidDevice()) d = { icon: "share-android", title: "Android app coming soon",
    text: "Soon you'll save from any shop on your phone: tap Share and choose NFA Wishlist. For now, paste a link above." };
  else if (chromeComputer()) {
    const ext = await askExtension({ type: "nfa-account" }).catch(() => null);
    d = ext ? { icon: "click", title: "You have the NFA extension", text: "Right-click any product photo on any shop and choose Save to NFA Wishlist. It lands here." }
      : { icon: "click", title: "Save with one right-click", text: "Add NFA Wishlist to Chrome, then right-click any product photo on any shop and choose Save to NFA Wishlist.",
        extra: el("a", { class: "btn-save", href: "get", target: "_blank", rel: "noopener", text: "Add to Chrome — free" }) };
  } else d = { icon: "phone", title: "Save from your iPhone",
    text: "Get the NFA Wishlist app, then tap Share in any shop to save it here. Android app coming soon. (The browser extension needs Chrome.)", extra: appBadge() };
  if (!after.isConnected || $("#saveShopping")) return; // the list got items while we waited
  after.after(el("section", { class: "save-shopping", id: "saveShopping", "aria-labelledby": "saveShoppingTitle" },
    el("p", { class: "save-shopping-label", text: "Save while you shop" }),
    el("div", { class: "save-shopping-row" },
      el("span", { class: "save-shopping-icon" }, emptyIcon(d.icon)),
      el("div", { class: "save-shopping-text" },
        el("h3", { id: "saveShoppingTitle", text: d.title }),
        el("p", { text: d.text }),
        d.extra ? el("div", { class: "save-shopping-extra" }, d.extra) : null))));
}

async function load() {
  const authMsg = await NFAAuth.finishRedirect(); // back from Google's sign-in page?
  readParams();
  renderAccount();
  if (authMsg) toast(authMsg);
  maybeAutoSignIn(); // in parallel: only acts if the NFA extension here is signed in and this site isn't
  if (!slug && params.has("start")) { showStart(); return; } // nfawishlist.com/?start → Start your wishlist
  if (!slug) { showLanding(); return; } // nfawishlist.com with no list code → home page
  // Signed in and it's your list: edit it here (same as the private edit link, but the token
  // stays in memory, so the address bar keeps showing the friends link).
  if (!isEdit && NFAAuth.user() && /^[A-Za-z0-9_-]{6,64}$/.test(slug)) {
    const mine = await rpc("my_edit_link", { p_slug: slug }).catch(() => null);
    if (mine && mine.token) { editToken = mine.token; isEdit = true; signedInOwner = true; }
  }
  // Owner's Preview & manage: render exactly what friends and family see; owner_* calls still use the token.
  if (isEdit && params.get("preview") === "1") { preview = true; isEdit = false; renderAccount(); }
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(slug)) { setState("This link is missing its list code. Ask for the link again."); return; }
  let data, ownsHere = false;
  try {
    // Friends link: also check (in parallel) whether this browser belongs to the list's owner.
    [data, ownsHere] = await Promise.all([
      isEdit || preview ? ownerRpc("owner_list", {}) : rpc("get_shared_list", { p_slug: slug }),
      isEdit || preview ? false : isMyList(slug),
    ]);
  } catch (e) { setState("Couldn't load this list. Check your connection and refresh."); return; }
  if (!data) {
    if (isEdit || preview) setState("This edit link doesn't work anymore. Open your list again from the NFA Wishlist extension (⋯ → Open wishlist).");
    else showNotFound();
    return;
  }
  if (isEdit || preview) rememberMyList(slug); // this browser now knows the list is yours
  if (isEdit && data.owner_signed_in === false) ownerSignedIn = false;
  const owner = isEdit || viewOnlyOwner || ownsHere || data.is_owner === true;
  document.body.classList.add(isEdit ? "owner" : owner ? "owner-view" : "friend");
  if (preview) document.body.classList.add("preview");
  listTitle = data.title;
  renderHeader(owner);
  items = Array.isArray(data.items) ? data.items : [];
  // Preview starts with gifts hidden: nothing shows as gifted until Show gifted is on (Dec 16, Sean).
  if (preview) {
    items = items.filter((it) => !it.hidden); // hidden items never reach friends and family
    items.forEach(noneGifted);
  }
  render(owner);
  if (preview) setupPreview();
  loadDetails(); // note + shipping address (each optional)
  resumePendingMark();
  resumeShareAfterSignIn();
  maybeAsk();
  if (params.get("new") === "1") { // just started on the website
    params.delete("new");
    history.replaceState(null, "", `${location.pathname}?${params}`);
    if (isEdit) toast("Your new wishlist is ready.");
  }
}

// ---------- Start your wishlist on the website (Nov 28; Figma "Friends → users" Step 2) ----------
// nfawishlist.com/?start: sign in (Google or email) → start_my_list() (migration 016) makes the list, or
// returns the one this account already has (one per person, like the extension) → open it.
function showStart() {
  setState("");
  document.body.classList.add("home", "start-page");
  document.title = "Start your wishlist · NFA Wishlist";
  $("#start").hidden = false;
  $("#startGoogle").onclick = () => openSignIn({ emailAfter: () => { renderAccount(); goStart(); } });
  if (NFAAuth.user()) goStart();
}
let starting = false;
async function goStart() {
  if (starting) return;
  starting = true;
  const err = $("#startError"), actions = $(".start-actions");
  err.hidden = true;
  actions.hidden = true;
  const busy = el("p", { class: "start-busy", role: "status", text: "Opening your wishlist…" });
  actions.after(busy);
  try {
    const r = await rpc("start_my_list", {});
    if (!r || !r.slug) throw new Error("no list");
    location.replace(`${location.pathname}?list=${encodeURIComponent(r.slug)}${r.created ? "&new=1" : ""}`);
  } catch (e) {
    busy.remove();
    actions.hidden = false;
    starting = false;
    err.textContent = /sign in/i.test(e.message || "")
      ? "Sign in again to start your wishlist."
      : "Couldn't open your wishlist. Check your connection and try again.";
    err.hidden = false;
  }
}

function showLanding() {
  setState("");
  document.body.classList.add("home");
  document.title = "NFA Wishlist · Shop small, shop local";
  $("#landing").hidden = false;
  // Phones, Safari, Firefox (Nov 28): the main button starts a list on the website instead of the Chrome store.
  // App Store badge (Dec 14): iPhone/iPad → the badge is the main button + "Or start on the website";
  // computers → beside the main button; Android → never.
  const box = $(".landing-cta");
  if (!chromeComputer()) {
    // Worded for phones (the extension and right-click are computer-only).
    $(".landing-lead").textContent = androidDevice()
      ? "NFA Wishlist is free and works on any phone or computer. Add gifts from any independent shop to your wishlist, then share the link with friends and family. Gifters quietly mark what they've gifted so nobody doubles up. The surprise stays a surprise."
      : "NFA Wishlist is free on iPhone, on the web and in Chrome. Add gifts from any independent shop to your wishlist, then share the link with friends and family. Gifters quietly mark what they've gifted so nobody doubles up. The surprise stays a surprise.";
    const step1 = $(".steps li");
    step1.textContent = "";
    step1.append(el("b", { text: "Add gifts to your wishlist." }), " Paste a link from any shop's website and the photo, name and price fill in, or add your own. On a computer with Chrome, the NFA extension saves gifts with a right-click.");
    const cta = $(".landing-cta a");
    cta.href = "./?start"; cta.textContent = "Start your wishlist";
    cta.removeAttribute("target"); cta.removeAttribute("rel");
    if (iosDevice()) {
      cta.className = "text-link"; cta.textContent = "Or start on the website";
      box.classList.add("stack");
      box.prepend(appBadge(true));
    }
  }
  if (!iosDevice() && !androidDevice()) box.append(appBadge());
  showMyListLink();
  setupHomeFoot();
}
// Home page footer (Nov 25): invite to install, worded for the home page; no button where Chrome can't install it.
function setupHomeFoot() {
  const chrome = chromeComputer();
  $("#footMade").hidden = true;
  $("#footGrow").hidden = false;
  $("#footGrowTitle").textContent = "Ready to make your own wishlist?";
  $("#footGrowText").textContent = chrome
    ? "Save gifts from small shops with one right-click. Share one link. Free."
    : "Free for Chrome on your computer. Save gifts from small shops and share one link.";
  const b = $("#footGrowBtn");
  b.hidden = false;
  // Phones, Safari, Firefox: start on the website (Nov 28). Chrome on a computer: the extension.
  if (chrome) { b.href = "get"; b.textContent = "Add to Chrome — free"; }
  else {
    b.href = "./?start"; b.textContent = "Start your wishlist";
    $("#footGrowText").textContent = "Save gifts from small shops and share one link. Free.";
  }
  b.removeAttribute("target");
  // App Store badge (Dec 14): iPhone/iPad → the badge instead of the button; computers → beside it; Android → none.
  if (iosDevice()) {
    b.hidden = true;
    $("#footGrowText").textContent = "Get the free NFA Wishlist app for iPhone. Save gifts from small shops, share one link.";
  }
  setFootBadge(!androidDevice());
}
function setFootBadge(show) {
  const box = $("#footCta");
  box.querySelectorAll(".app-badge").forEach((n) => n.remove());
  if (show) box.append(appBadge());
}

// Home page, signed in: link to your own list.
async function showMyListLink() {
  const box = $("#myList");
  $("#openMine").hidden = true;
  if (!NFAAuth.user()) { box.hidden = true; return; }
  const mine = await rpc("my_list_link", {}).catch(() => null);
  box.textContent = "";
  if (mine && mine.slug) {
    // Nov 25 (Sean): in the header next to your picture, not under the first paragraph.
    const a = $("#openMine");
    a.href = `${location.pathname}?list=${encodeURIComponent(mine.slug)}`;
    a.textContent = "Open your list";
    a.hidden = false;
    box.hidden = true;
    return;
  }
  box.hidden = true;
  // Signed in, no list yet (Nov 28): "Start your wishlist" in the header.
  const a = $("#openMine");
  a.href = `${location.pathname}?start`;
  a.textContent = "Start your wishlist";
  a.hidden = false;
}

// The website's sign-in ran out or was rejected (Nov 29): show "Sign in" again and say so once.
window.addEventListener("nfa-signed-out", () => {
  renderAccount();
  toast("Your sign-in on this website ended. Sign in again at the top right.");
});

// ---------- account (optional Google sign-in) ----------
// Signed out: a quiet "Sign in" text link. Signed in: a round initial that opens Email / Sign out.
function renderAccount() {
  const box = $("#account");
  box.textContent = "";
  const u = NFAAuth.user();
  if (!u || preview) { // preview: show what friends and family see (signed out), without signing you out
    const b = document.createElement("button");
    b.type = "button"; b.className = "text-link"; b.textContent = "Sign in";
    b.setAttribute("aria-haspopup", "menu");
    b.onclick = (e) => {
      if (preview) { toast("This is a preview. Friends and family see a Sign in link here."); return; }
      e.stopPropagation();
      openSignIn();
    };
    box.append(b);
    return;
  }
  const b = document.createElement("button");
  b.type = "button"; b.className = "avatar-btn"; b.setAttribute("aria-haspopup", "menu");
  b.setAttribute("aria-label", `Account: ${u.email || "signed in"}`);
  b.title = u.email || "Signed in";
  if (u.google === false) { // signed in with an email code: a plain person icon, not a letter
    b.classList.add("avatar-generic");
    const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("width", "18"); svg.setAttribute("height", "18");
    svg.setAttribute("fill", "currentColor"); svg.setAttribute("aria-hidden", "true");
    const head = document.createElementNS(NS, "circle");
    head.setAttribute("cx", "12"); head.setAttribute("cy", "8.5"); head.setAttribute("r", "4");
    const body = document.createElementNS(NS, "path");
    body.setAttribute("d", "M4 20.5c.6-4 3.9-6.5 8-6.5s7.4 2.5 8 6.5z");
    svg.append(head, body);
    b.appendChild(svg);
  } else b.textContent = ((u.name || u.email || "?").trim()[0] || "?").toUpperCase();
  b.onclick = (e) => {
    e.stopPropagation();
    openMenu(b, [
      { info: u.email ? `Signed in as ${u.email}` : "Signed in" },
      { label: "Sign out", run: async () => { await NFAAuth.signOut(); location.reload(); } },
    ]);
  };
  box.append(b);
}

// ---- list title: click to rename in place (Sean, Nov 22). Return or click away saves, Escape cancels. ----
function makeTitleEditable(el, { max, getText, save }) {
  el.tabIndex = 0;
  el.setAttribute("role", "textbox");
  el.setAttribute("aria-label", "Wishlist name");
  el.title = "Click to rename";
  el.classList.add("title-editable");
  let before = "";
  const start = () => {
    if (el.isContentEditable) return;
    before = getText();
    el.textContent = before;
    el.contentEditable = "plaintext-only";
    el.classList.add("editing");
    el.focus();
    const r = document.createRange(); r.selectNodeContents(el);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  };
  const finish = (keep) => {
    if (!el.isContentEditable) return;
    el.contentEditable = "false";
    el.classList.remove("editing");
    const text = el.textContent.replace(/\s+/g, " ").trim().slice(0, max);
    if (!keep || !text || text === before) { el.textContent = before; return; }
    el.textContent = text;
    save(text, before);
  };
  el.addEventListener("click", start);
  el.addEventListener("keydown", (e) => {
    if (!el.isContentEditable) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); start(); }
      return;
    }
    if (e.isComposing) return;
    if (e.key === "Enter") { e.preventDefault(); el.blur(); }
    else if (e.key === "Escape") { e.preventDefault(); finish(false); el.focus(); }
  });
  el.addEventListener("blur", () => finish(true));
  return start;
}

function renderHeader(owner) {
  document.title = `${listTitle} · NFA Wishlist`;
  if (!$("#title").isContentEditable) $("#title").textContent = listTitle;
  wireTitleEdit();
  $("#explainer").textContent = preview // owner's Preview & manage: exactly what friends and family read
    ? "Tap “Mark as gifted” when you get something, so nobody doubles up. The list owner won't see it unless they peek."
    : signedInOwner
    ? "This is your list. Edit it here, and use the share button to copy the link for friends and family. What's been gifted stays hidden unless you peek (⋯ → Preview & manage)."
    : isEdit
    ? "Private edit link: don't share it. Use the share button for friends and family." // short (Sean, Dec 9)
    : owner
      ? "Don't spoil the surprise! This is your list, so what friends and family buy stays hidden from you."
      : "Tap “Mark as gifted” when you get something, so nobody doubles up. The list owner won't see it unless they peek.";
  $("#shareBtn").hidden = !isEdit;
  $("#listMenuBtn").hidden = !isEdit;
  $("#shareGate").hidden = !(isEdit && !ownerSignedIn);
  if (isEdit && !ownerSignedIn && NFAAuth.user()) otherAccountGate();
  $("#ownerGate").hidden = !(owner && !isEdit); // signed-out owner on the friends link
  // The tips line can be dismissed for good in this browser (Sean, Nov 26): friends and family's
  // "Tap Mark as gifted…" and the signed-in owner's "This is your list…". Never the private edit link
  // warning or the owner's "Don't spoil the surprise!". In the owner's preview the ✕ shows but doesn't stick.
  const tipKind = preview || (!owner && !isEdit) ? "friends" : signedInOwner ? "owner" : null;
  const tipsOff = store_.get(TIPS_KEY) || {};
  $("#explainerHide").hidden = !tipKind;
  $("#explainerRow").hidden = !$("#ownerGate").hidden // the card says it; don't repeat
    || (tipKind && !preview && tipsOff[tipKind] === true);
  $("#explainerHide").onclick = () => {
    if (preview) { toast("This is a preview. Friends and family can hide these tips here."); return; }
    const set = (on) => { const t = store_.get(TIPS_KEY) || {}; if (on) t[tipKind] = true; else delete t[tipKind]; store_.set(TIPS_KEY, t); $("#explainerRow").hidden = on; };
    set(true);
    toast("Tips hidden.", () => { set(false); $("#explainerHide").focus(); });
  };
  setupGrow(!owner && !isEdit);
  $("#intro").hidden = false;
}

const byPosition = (a, b) => ((a.position ?? Infinity) - (b.position ?? Infinity)) || (Date.parse(b.saved_at || 0) - Date.parse(a.saved_at || 0));

function render(owner) {
  const grid = $("#items");
  grid.textContent = "";
  const list = isEdit ? [...items].sort(byPosition) : items;
  renderDetails(); // + Add item only shows once the list has items
  if (!list.length) { showEmptyList(); return; }
  setState("");
  const tpl = $("#itemTpl");
  // Friends: what's still available stays on top; anything already bought moves to a
  // "Gifted" section at the bottom (owner's own page: "Received"). (Only on load: a fresh mark stays put so Undo is easy.)
  // Owner (edit link): things they marked "I own this" move down the same way. Never friends' marks.
  const friends = !isEdit && !owner;
  // Owner: items hidden from the share link get their own "Hidden" section, above "Received".
  const hiddenOnes = isEdit ? list.filter((it) => it.hidden === true) : [];
  // More than one of an item (migration 014): friends and family see it split — what's still left
  // stays in the list ("(4)"), what's gifted gets its own card in Gifted ("(2)").
  const multi = (it) => friends && qtyOf(it) > 1;
  const bought = isEdit ? list.filter((it) => it.owned === true && !hiddenOnes.includes(it))
    : friends ? list.filter((it) => (multi(it) ? giftedOf(it) > 0 : it.claimed === true)) : [];
  const onTop = list.filter((it) => !hiddenOnes.includes(it) && (multi(it) ? giftedOf(it) < qtyOf(it) : !bought.includes(it)));
  onTop.forEach((it) => grid.appendChild(card(tpl, it, owner, multi(it) ? "left" : null)));
  const hiddenGrid = $("#hiddenGrid");
  hiddenGrid.textContent = "";
  hiddenOnes.forEach((it) => hiddenGrid.appendChild(card(tpl, it, owner)));
  hiddenGrid.hidden = $("#hiddenRow").hidden = !hiddenOnes.length;
  const boughtGrid = $("#bought");
  boughtGrid.textContent = "";
  bought.forEach((it) => boughtGrid.appendChild(card(tpl, it, owner, multi(it) ? "gifted" : null)));
  $("#boughtHead").textContent = isEdit ? "Received" : "Gifted";
  boughtGrid.hidden = $("#boughtRow").hidden = !bought.length;
  $("#manageBtn").hidden = !(preview && showGifted);
}

// ---------- cards ----------

// How many of an item the owner wants (1–99), and how many are gifted (friends and family / preview only).
const qtyOf = (it) => Math.min(99, Math.max(1, Math.round(Number(it.quantity)) || 1));
const giftedOf = (it) => (it.gifted != null ? Math.min(qtyOf(it), Math.max(0, Number(it.gifted) || 0)) : (it.claimed ? qtyOf(it) : 0));

// part: null (one card per item), "left" (still to gift) or "gifted" — friends and family split items with a quantity.
function card(tpl, it, owner, part = null) {
  const node = tpl.content.firstElementChild.cloneNode(true);
  node.dataset.id = it.id;
  const link = shopLink(it);
  const amazon = it.amazon_blocked === true || nfaIsAmazon(it.url);

  // Photo, or placeholder
  const media = $(".media", node), img = $(".img", node), noimg = $(".noimg", node);
  const showPlaceholder = () => { img.hidden = true; noimg.hidden = false; };
  $(".noimg-store", node).textContent = amazon ? "" : (it.store || "");
  const src = imageLink(it);
  // Grey box (pulsing) until the photo arrives, then it fades in.
  if (src) { media.classList.add("loading"); img.onload = () => { fitPhoto(img); media.classList.remove("loading"); }; img.addEventListener("error", () => media.classList.remove("loading")); img.src = src; img.alt = it.name || ""; img.onerror = showPlaceholder; } else showPlaceholder();
  if (amazon) {
    const alt = $(".alt", node), q = encodeURIComponent(it.name || "");
    alt.hidden = false;
    $(".alt-etsy", alt).href = `https://www.etsy.com/search?q=${q}`;
    $(".alt-web", alt).href = `https://www.google.com/search?tbm=shop&q=${q}+-amazon`;
    node.classList.add("amazon"); // grey on hover, name crossed out and locked, no ⋯ menu
  }
  $(".badge-out", node).hidden = it.in_stock !== false;

  // Photo is a real link to the store page: a plain click opens a new tab; Cmd/Ctrl-click or
  // middle-click opens it in the background (only real links can do that; scripts can't).
  if (link) {
    const a = $(".media-link", node);
    a.href = link;
    a.hidden = false;
    a.title = `Open on ${it.store || "the store's site"}`;
    a.setAttribute("aria-label", `Open ${it.name || "item"} on ${it.store || "the store's site"}`);
    const note = () => recordVisit(it, owner);
    a.addEventListener("click", note);
    a.addEventListener("auxclick", (e) => { if (e.button === 1) note(); });
  }

  // Overlay: store name, ⋯ menu, and (edit link only) 🗑
  $(".ov-store", node).textContent = amazon ? "" : (it.store || "");
  const label = it.name || "this item";
  const more = $(".more", node), moreTouch = $(".more-touch", node);
  more.setAttribute("aria-label", `More options for ${label}`);
  moreTouch.setAttribute("aria-label", `More options for ${label}`);
  $(".del", node).setAttribute("aria-label", `Remove ${label}`);
  // Friends and family: "Mark as gifted" (Sean, Nov 21).
  // Owner's own page says "received" (Sean, Nov 21); friends and family say "gifted".
  $(".buy", node).textContent = isEdit ? "Mark as received" : "Mark as gifted";
  $(".buy", node).setAttribute("aria-label", isEdit ? `Mark ${label} as received` : `Mark ${label} as gifted`);
  $(".unbuy", node).setAttribute("aria-label", `I gifted ${label}. Click to undo.`);
  const openCardMenu = (e) => {
    e.stopPropagation();
    const btn = e.currentTarget;
    const inTop = node.parentElement === $("#items");
    const isFirst = !node.previousElementSibling, isLast = !node.nextElementSibling;
    const hideEntry = isEdit && { icon: it.hidden ? "show" : "hide", label: it.hidden ? "Show" : "Hide", run: () => setHidden(it, node, !it.hidden) };
    const deleteEntry = isEdit && { icon: "trash", label: "Delete", run: () => removeItem(it, node) };
    if (amazon) { openMenu(btn, [hideEntry, deleteEntry], node); return; } // Amazon: nothing to open, copy or edit
    openMenu(btn, [
      isEdit && { icon: "edit", label: "Edit details", run: () => openNewItem(it) }, // Nov 28: same dialog as Add item
      link && { icon: "open", label: "Open in new tab", run: () => visitStore(it, link, owner) },
      link && { icon: "copy", label: "Copy link", run: () => copyText(link, "Link copied.") },
      isEdit && inTop && !isFirst && { icon: "top", label: "Move to top", run: () => moveToTop(it) },
      isEdit && inTop && !isFirst && { icon: "up", label: "Move up", run: () => moveBy(it, node, -1) },
      isEdit && inTop && !isLast && { icon: "down", label: "Move down", run: () => moveBy(it, node, 1) },
      hideEntry,
      deleteEntry,
    ], node);
  };
  more.onclick = openCardMenu;
  moreTouch.onclick = openCardMenu;
  // Friends and family (and Preview, and the owner on the friends link): no ⋯ menu at all (Sean, Dec 17).
  // The photo is the link (opens the shop in a new tab); right-click / long-press gives the browser's Copy link.
  if (!isEdit) { more.remove(); moreTouch.remove(); }

  // Text
  $(".t-name", node).textContent = it.name || "Untitled item";
  $(".t-name", node).title = it.name || "";
  $(".t-desc", node).textContent = it.description || "";
  $(".t-price", node).textContent = nfaPriceText(it.price, it.currency, it.price_label);
  // "(6)" after the price, only for 2 or more (Figma "Quantity"; never the word "wants").
  // Split cards show what's left / what's gifted. Drawn by CSS (::after), so editing the price is unaffected.
  const shown = part === "left" ? qtyOf(it) - giftedOf(it) : part === "gifted" ? giftedOf(it) : qtyOf(it);
  if (qtyOf(it) > 1 && shown > 0) { $(".t-price", node).dataset.qty = shown; $(".t-price", node).classList.add("has-qty"); }

  if (isEdit) {
    const del = $(".del", node);
    del.hidden = false;
    del.onclick = (e) => { e.stopPropagation(); removeItem(it, node); };
    if (amazon) node.querySelectorAll(".txt > div").forEach((el) => el.removeAttribute("data-placeholder")); // crossed out, can't be edited
    else node.querySelectorAll(".txt > div").forEach((el) => makeEditable(el, it, node));
    makeDraggable(node, it);
    wireOwned(node, it);
    showHidden(node, it);
    $(".hid", node).onclick = (e) => { e.stopPropagation(); e.preventDefault(); setHidden(it, node, false); };
  } else if (!owner) {
    wireClaim(node, it, part);
  }
  return node;
}

// ---------- "How many" (Nov 25, migration 014; Figma "Quantity") ----------
// − n + stepper that fills its box. Typing a number works too; arrows step; it stays within 1…max.
function stepper(value, max, label) {
  let v = Math.min(max, Math.max(1, value));
  const minus = el("button", { type: "button", class: "step-btn", "aria-label": "One fewer", text: "−" });
  const plus = el("button", { type: "button", class: "step-btn", "aria-label": "One more", text: "+" });
  const input = el("input", { type: "text", inputmode: "numeric", class: "step-val", role: "spinbutton", autocomplete: "off",
    "aria-label": label, "aria-valuemin": "1", "aria-valuemax": String(max) });
  const box = el("div", { class: "stepper" }, minus, input, plus);
  const set = (n) => {
    v = Math.min(max, Math.max(1, Math.round(Number(n)) || 1));
    input.value = String(v);
    input.setAttribute("aria-valuenow", String(v));
    minus.disabled = v <= 1; plus.disabled = v >= max;
  };
  minus.onclick = () => set(v - 1);
  plus.onclick = () => set(v + 1);
  input.addEventListener("input", () => { const d = input.value.replace(/\D/g, "").slice(0, 2); if (d !== input.value) input.value = d; });
  input.addEventListener("change", () => set(input.value));
  input.addEventListener("blur", () => set(input.value));
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowUp") { e.preventDefault(); set(v + 1); }
    else if (e.key === "ArrowDown") { e.preventDefault(); set(v - 1); }
  });
  set(v);
  return { el: box, input, value: () => { set(input.value); return v; } };
}

// Owner: card ⋯ → How many… → stepper under the text, Cancel / Save. Return saves, Escape cancels.
// withPrice: opened by clicking the price of an item with 2 or more (Sean, Nov 26) — no focus grab, and it
// closes by itself when focus leaves both the price and the stepper without the number being changed.
function openQtyEditor(node, it, withPrice = null) {
  const open = document.querySelector(".qty-edit");
  if (open) open.remove();
  const st = stepper(qtyOf(it), 99, `How many ${it.name || "of this item"}`);
  const cancel = el("button", { type: "button", class: "text-link", text: "Cancel" });
  const save = el("button", { type: "button", class: "btn-save raised", text: "Save" });
  const box = el("div", { class: "qty-edit" }, st.el, el("div", { class: "form-actions" }, cancel, save));
  $(".txt", node).after(box);
  node.draggable = false;
  const close = (focusBack = true) => { box.remove(); node.draggable = true; if (focusBack) refocus(it); };
  cancel.onclick = () => close();
  save.onclick = async () => {
    if (withPrice && withPrice.isContentEditable) withPrice.blur(); // keep the price being typed (it saves on blur)
    const n = st.value(), old = qtyOf(it);
    if (n === old) { close(); return; }
    save.disabled = true;
    try {
      if (!(await ownerRpc("owner_update_item", { p_item_id: it.id, p_patch: { quantity: n } }))) throw new Error("not saved");
      it.quantity = n;
      render(true);
      refocus(it);
      announce(n > 1 ? `${it.name || "Item"}: ${n}` : `${it.name || "Item"}: just one`);
    } catch (e) {
      save.disabled = false;
      toast("Couldn't save that change.");
    }
  };
  box.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); save.click(); }
  });
  if (withPrice) {
    const untouched = () => st.value() === qtyOf(it);
    const maybeClose = () => setTimeout(() => {
      const a = document.activeElement;
      if (box.isConnected && !box.contains(a) && a !== withPrice && untouched()) close(false);
    }, 0);
    box.addEventListener("focusout", maybeClose);
    // − / + / Cancel / Save don't take focus from the price (Safari doesn't focus buttons on click).
    box.addEventListener("mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); });
    withPrice.addEventListener("blur", maybeClose, { once: true });
    withPrice.addEventListener("keydown", (e) => { if (e.key === "Escape" && untouched()) close(false); }, { once: true });
    return;
  }
  st.input.focus();
  st.input.select();
}

// ---------- owner: "Mark as received" → "✓ Received" (their own flag, separate from friends' marks) ----------

function wireOwned(node, it) {
  const buy = $(".buy", node), unbuy = $(".unbuy", node);
  $(".unbuy-on", node).textContent = "✓ Received";
  unbuy.setAttribute("aria-label", `${it.name || "This item"} is marked as received. Click to undo.`);
  // Owner's own page: items they own stay in full colour (greyed-out is only for friends,
  // where it means "not available"). They still move to the bottom section on the next load.
  const show = () => {
    buy.hidden = it.owned === true;
    unbuy.hidden = it.owned !== true;
  };
  show();
  async function setOwned(value) {
    buy.disabled = unbuy.disabled = true;
    try {
      if (!(await ownerRpc("owner_set_owned", { p_item_id: it.id, p_owned: value }))) throw new Error("not saved");
      it.owned = value;
      show();
      if (value) {
        toast("Marked as received. Friends and family will see it's taken.", () => setOwned(false));
      } else {
        toast("No longer marked as received.");
      }
    } catch (e) {
      toast("Couldn't save that. Try again.");
    } finally {
      buy.disabled = unbuy.disabled = false;
    }
  }
  buy.onclick = (e) => { e.stopPropagation(); setOwned(true); };
  unbuy.onclick = (e) => { e.stopPropagation(); setOwned(false); };
}

// ---------- owner: hide from the share link (migration 013) ----------
// The card stays where it is (full colour) until the next load, which moves it to "Hidden".

function showHidden(node, it) {
  $(".hid", node).hidden = it.hidden !== true;
  node.classList.toggle("is-hidden", it.hidden === true);
  $(".hid", node).setAttribute("aria-label", `${it.name || "This item"} is hidden from your share link. Show it.`);
}
async function setHidden(it, node, hidden) {
  try {
    if (!(await ownerRpc("owner_set_hidden", { p_item_id: it.id, p_hidden: hidden }))) throw new Error("not saved");
    it.hidden = hidden;
    showHidden(node, it);
    toast(hidden ? "Hidden from your share link." : "Showing on your share link again.", () => setHidden(it, node, !hidden));
  } catch (e) {
    toast("Couldn't save that. Try again.");
  }
}

// ---------- owner: remove / undo / move / edit / reorder ----------

async function removeItem(it, node) {
  try {
    const row = await ownerRpc("owner_delete_item", { p_item_id: it.id });
    items = items.filter((x) => x.id !== it.id);
    node.remove();
    if (!items.length) { showEmptyList(); renderDetails(); }
    if (row) toast("Item removed", async () => {
      try {
        await ownerRpc("owner_restore_item", { p_item: row });
        items.push({ ...it });
        render(true);
      } catch (e) { toast("Couldn't undo. Try again."); }
    });
  } catch (e) { toast("Couldn't remove that. Try again."); }
}

async function setPosition(it, position) {
  it.position = position;
  await ownerRpc("owner_update_item", { p_item_id: it.id, p_patch: { position } });
}

async function moveToTop(it) {
  const sorted = [...items].sort(byPosition);
  if (sorted[0] === it) return;
  const top = sorted[0].position ?? 0;
  try {
    await setPosition(it, top - 1); render(true);
    window.scrollTo({ top: 0, behavior: reduceMotion() ? "auto" : "smooth" });
    refocus(it); announce(`${it.name || "Item"} moved to the top.`);
  } catch (e) { toast("Couldn't move that. Try again."); }
}

// Keyboard/no-drag reorder: one step up (-1) or down (+1) within the main grid.
async function moveBy(it, node, dir) {
  const cards = [...$("#items").children];
  const i = cards.indexOf(node), j = i + dir;
  if (i < 0 || j < 0 || j >= cards.length) return;
  const pos = (n) => { const x = n && items.find((y) => y.id === n.dataset.id); return x ? x.position : null; };
  // New spot: between the neighbour we jump over and the one after it.
  const a = pos(cards[j]), b = pos(cards[j + dir]);
  const p = b == null ? a + dir : (a + b) / 2;
  try {
    if (a == null || (b != null && Math.abs(b - a) < 1e-9)) { // missing/too-close positions: renumber in the new order
      cards.splice(j, 0, cards.splice(i, 1)[0]);
      for (let k = 0; k < cards.length; k++) await setPosition(items.find((y) => y.id === cards[k].dataset.id), k);
    } else {
      await setPosition(it, p);
    }
    render(true); refocus(it);
    announce(`${it.name || "Item"} moved ${dir < 0 ? "up" : "down"}.`);
  } catch (e) { toast("Couldn't move that. Try again."); }
}
// After a re-render, put focus back on the moved card's ⋯ button.
function refocus(it) {
  const btn = document.querySelector(`.card[data-id="${CSS.escape(it.id)}"] .more`);
  if (btn) btn.focus({ preventScroll: false });
}

function makeEditable(el, it, cardNode) {
  const field = el.dataset.field;
  el.tabIndex = 0;
  el.setAttribute("role", "textbox");
  el.setAttribute("aria-label", { name: "Item name", description: `Description for ${it.name || "item"}`, price: `Price for ${it.name || "item"}` }[field] || field);
  el.title = "Click to edit";
  let before = "";
  const start = () => {
    if (el.isContentEditable) return;
    before = el.textContent;
    if (field === "price") el.textContent = nfaPriceText(it.price, it.currency, it.price_label);
    // 2 or more of this item: the "How many" stepper shows under the price while it's edited.
    if (field === "price" && qtyOf(it) > 1 && !$(".qty-edit", cardNode)) openQtyEditor(cardNode, it, el);
    el.contentEditable = "plaintext-only";
    el.classList.add("editing");
    cardNode.draggable = false;
    el.focus();
    const r = document.createRange(); r.selectNodeContents(el); r.collapse(false);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  };
  const finish = async (save) => {
    if (!el.isContentEditable) return;
    el.contentEditable = "false";
    el.classList.remove("editing");
    cardNode.draggable = true;
    const text = el.textContent.replace(/\s+/g, " ").trim();
    if (!save) { el.textContent = before; return; }
    let value = text;
    if (field === "price") {
      // A number (with or without a currency) or any text, like "priceless". Bare number: this item's currency, else $.
      const p = nfaParsePrice(text, it.currency);
      el.textContent = nfaPriceText(p.price, p.currency, p.label);
      const same = p.price === (it.price == null ? null : Number(it.price)) && (p.currency || null) === (it.currency || null) && (p.label || null) === (it.price_label || null);
      if (same) return;
      const old = { price: it.price ?? null, currency: it.currency ?? null, price_label: it.price_label ?? null };
      Object.assign(it, { price: p.price, currency: p.currency, price_label: p.label });
      const patch = { price: p.price, currency: p.currency, price_label: p.label };
      try {
        await ownerRpc("owner_update_item", { p_item_id: it.id, p_patch: patch });
        if (!text && (old.price != null || old.price_label)) {
          toast("Price removed", async () => {
            Object.assign(it, old);
            try { await ownerRpc("owner_update_item", { p_item_id: it.id, p_patch: old }); render(true); }
            catch (e) { toast("Couldn't undo. Try again."); }
          });
        }
      } catch (e) {
        Object.assign(it, old);
        el.textContent = before;
        toast("Couldn't save that change.");
      }
      return;
    } else {
      if (field === "name" && !text) { el.textContent = before; return; }
      el.textContent = text;
      if (text === (it[field] || "")) return;
    }
    const old = it[field];
    it[field] = value;
    try {
      await ownerRpc("owner_update_item", { p_item_id: it.id, p_patch: { [field]: value } });
      if ((value === null || value === "") && old != null && old !== "") {
        toast(`${field === "price" ? "Price" : "Description"} removed`, async () => {
          it[field] = old;
          try { await ownerRpc("owner_update_item", { p_item_id: it.id, p_patch: { [field]: old } }); render(true); }
          catch (e) { toast("Couldn't undo. Try again."); }
        });
      }
    } catch (e) {
      it[field] = old;
      el.textContent = before;
      toast("Couldn't save that change.");
    }
  };
  el.addEventListener("click", start);
  el.addEventListener("keydown", (e) => {
    if (!el.isContentEditable) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); start(); } return; }
    if (e.key === "Enter") { e.preventDefault(); el.blur(); }
    else if (e.key === "Escape") { e.preventDefault(); finish(false); }
  });
  el.addEventListener("blur", () => finish(true));
}

// Drag to reorder (desktop). Cards move out of the way while dragging; only the moved card saves.
let dragged = null, dragStart = -1;
const indexOf = (n) => [...n.parentNode.children].indexOf(n);
function makeDraggable(node, it) {
  node.draggable = true;
  node.addEventListener("dragstart", (e) => {
    if (node.querySelector(".editing")) { e.preventDefault(); return; }
    dragged = node; dragStart = indexOf(node);
    node.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", "");
  });
  node.addEventListener("dragend", async () => {
    node.classList.remove("dragging");
    dragged = null;
    if (indexOf(node) === dragStart) return;
    const pos = (n) => { const x = n && items.find((i) => i.id === n.dataset.id); return x ? x.position : null; };
    const a = pos(node.previousElementSibling), b = pos(node.nextElementSibling);
    let p = a == null ? (b == null ? 0 : b - 1) : b == null ? a + 1 : (a + b) / 2;
    if (a != null && b != null && !(b - a > 1e-9)) {
      // Positions got too close after many moves: renumber all once.
      const ids = [...$("#items").children].map((n) => n.dataset.id);
      try { for (let k = 0; k < ids.length; k++) await setPosition(items.find((i) => i.id === ids[k]), k); }
      catch (e) { toast("Couldn't save the new order."); }
      return;
    }
    try { await setPosition(it, p); } catch (e) { toast("Couldn't save the new order."); render(true); }
  });
}
$("#items").addEventListener("dragover", (e) => {
  if (!dragged) return;
  e.preventDefault();
  const over = e.target.closest(".card");
  if (!over || over === dragged) return;
  const r = over.getBoundingClientRect();
  const ref = e.clientX < r.left + r.width / 2 ? over : over.nextElementSibling;
  if (ref !== dragged && dragged.nextElementSibling !== ref) $("#items").insertBefore(dragged, ref);
});
$("#items").addEventListener("drop", (e) => { if (dragged) e.preventDefault(); });
// Scroll while dragging (Sean, Dec 3): the browser's own drag barely scrolls, and the sticky header hides the top
// edge, so moving a card from the bottom of a long list up to the second row took ages. Near the top (just under
// the header) or the bottom of the window the page scrolls by itself, faster the closer you get to the edge
// (up to ~2 screens a second), every frame, even while the pointer holds still.
const dragScroll = { y: null, raf: 0 };
document.addEventListener("dragover", (e) => { if (dragged) dragScroll.y = e.clientY; });
function dragScrollTick() {
  dragScroll.raf = 0;
  if (!dragged) { dragScroll.y = null; return; }
  const y = dragScroll.y;
  if (y != null) {
    const zone = Math.min(140, innerHeight / 4);
    const top = Math.max(0, $("#head").getBoundingClientRect().bottom); // sticky header covers this much
    let v = 0;
    if (y < top + zone) v = -((top + zone - Math.max(y, top)) / zone);
    else if (y > innerHeight - zone) v = (y - (innerHeight - zone)) / zone;
    if (v) window.scrollBy(0, Math.sign(v) * Math.round(4 + 30 * Math.min(1, Math.abs(v)) ** 2));
  }
  dragScroll.raf = requestAnimationFrame(dragScrollTick);
}
$("#items").addEventListener("dragstart", () => { if (!dragScroll.raf) dragScroll.raf = requestAnimationFrame(dragScrollTick); });

// ---------- owner on the friends link, signed out (Nov 24) ----------
$("#ownerGateSignIn").onclick = () => openSignIn(); // back here signed in → my_edit_link → owner page
$("#ownerGateFriend").onclick = () => { forgetMyList(slug); location.reload(); };

// ---------- sign in to share (owner page, owner not signed in yet) ----------
// Spotlight (Sean, Nov 22): everything else goes 75% dark so only the sign-in card stands out.
// Click the dark area or press Escape to go back.
function spotlight(card, scrim, focusEl) {
  const off = () => {
    card.classList.remove("spot"); scrim.classList.remove("on");
    setTimeout(() => { if (!scrim.classList.contains("on")) scrim.hidden = true; }, 200);
    document.removeEventListener("keydown", onKey, true);
  };
  const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); off(); } };
  scrim.hidden = false;
  void scrim.offsetWidth;
  scrim.classList.add("on");
  card.classList.add("spot");
  scrim.onclick = off;
  document.addEventListener("keydown", onKey, true);
  if (focusEl) focusEl.focus({ preventScroll: false });
  card.scrollIntoView({ block: "nearest", behavior: "smooth" });
  return off;
}
// Owner page of an extension list nobody signed in to yet, while the website is signed in as another account
// (Dec 3, Sean's wife; Figma "Sign-in fixes (Dec 3)" 3): say what's true and offer to combine them. The button is
// the usual "sign in in the extension"; the extension then asks which list to keep (its merge card).
let otherAccount = false;
function otherAccountGate() {
  if (otherAccount) return;
  otherAccount = true;
  $("#shareGate").classList.add("other-account");
  const u = NFAAuth.user() || {};
  $("#gateTitle").textContent = "This list is saved in the NFA extension";
  $("#shareGate .gate-body").textContent = `You're signed in on the website as ${u.email || "another account"}, and that account has a different list. Combine them in the extension so you have one list and one share link.`;
  $("#gateEmail").textContent = "Not now";
  $("#gateSignIn").textContent = "Combine them in the extension";
}
let gateSpotOff = null;
function pulseGate() { gateSpotOff = spotlight($("#shareGate"), $("#gateScrim"), $("#gateSignIn")); }
const SHARE_AFTER = "nfa-share-after-signin"; // sessionStorage: slug to share once the reload shows it signed in
// The owner page usually comes from the extension, so sign in there: Google gets linked to the same
// list and share link. (Signing in on the website alone would be a different, empty account.)
$("#gateSignIn").onclick = async () => {
  const fromShare = $("#shareGate").classList.contains("spot");
  if (gateSpotOff) { gateSpotOff(); gateSpotOff = null; }
  const ids = NFA_CONFIG.extensionIds || [];
  const rt = window.chrome && chrome.runtime && chrome.runtime.sendMessage ? chrome.runtime : null;
  const btn = $("#gateSignIn");
  if (!rt || !ids.length) { toast("Open the NFA Wishlist extension and sign in there."); return; }
  btn.disabled = true;
  toast("Finish signing in in the Google window.");
  let res = null;
  for (const id of ids) {
    res = await new Promise((resolve) => {
      try { rt.sendMessage(id, { type: "nfa-sign-in", slug }, (r) => { void chrome.runtime.lastError; resolve(r || null); }); }
      catch (e) { resolve(null); }
    });
    if (res && res.status !== "not-mine") break;
  }
  btn.disabled = false;
  if (res && res.status === "signed-in") {
    if (fromShare) {
      try { sessionStorage.setItem(SHARE_AFTER, slug); } catch (e) {}
    }
    location.reload();
  } else if (res && res.status === "merge") {
    toast("Your Google account already has a list. Click the NFA Wishlist icon in your Chrome toolbar to choose which to keep.", null, { sticky: true });
  } else if (res && res.status === "error") {
    toast(/cancel/i.test(res.message || "") ? "Sign-in cancelled." : "Sign-in didn't work. Try again.");
  } else {
    toast("Open the NFA Wishlist extension and sign in there.");
  }
};
// Owner page: "Sign in with email" also signs in in the extension (the email is added to the same
// list and share link), through the same dialog.
$("#gateEmail").onclick = () => {
  if (otherAccount) { if (gateSpotOff) { gateSpotOff(); gateSpotOff = null; } $("#shareGate").hidden = true; return; } // "Not now"
  const fromShare = $("#shareGate").classList.contains("spot");
  if (gateSpotOff) { gateSpotOff(); gateSpotOff = null; }
  openEmail({ via: "ext", after: (status) => {
    if (status === "merge") { toast("That email already has a list. Click the NFA Wishlist icon in your Chrome toolbar to choose which to keep.", null, { sticky: true }); return; }
    if (fromShare) { try { sessionStorage.setItem(SHARE_AFTER, slug); } catch (e) {} }
    location.reload();
  } });
};
// After a Share-initiated sign-in, copy the friends and family link.
async function resumeShareAfterSignIn() {
  let s = null;
  try { s = sessionStorage.getItem(SHARE_AFTER); sessionStorage.removeItem(SHARE_AFTER); } catch (e) {}
  if (!s || s !== slug || !isEdit || !ownerSignedIn) return;
  const url = friendsUrl();
  const ok = await copyQuiet(url);
  toast(ok ? "Link copied." : "Here's your link.", null, { sticky: true, url });
}

// ---------- owner header: share + ⋯ (Rename wishlist, Copy, Download; Nov 25 wording) ----------

// Share: copy the friends link and keep it on screen (until closed) to copy again or select by hand.
$("#shareBtn").onclick = async () => {
  if (isEdit && !ownerSignedIn) { pulseGate(); return; }
  const url = friendsUrl();
  const ok = await copyQuiet(url);
  toast(ok ? "Link copied." : "Here's your link.", null, { sticky: true, url });
};
$("#listMenuBtn").onclick = (e) => {
  e.stopPropagation();
  // Dec 9: no Add item here any more; the + Add item button beside the address does it (Sean). Settings, then exports.
  openMenu($("#listMenuBtn"), [
    { icon: "edit", label: "Rename wishlist", run: openRename },
    { icon: "note", label: "Add note / address", run: openDetails },
    { icon: "eye", label: "Preview & manage", run: () => location.assign(previewUrl(true)) },
    { sep: true },
    { icon: "copy", label: "Copy", hint: "(text)", run: copyList },
    { icon: "download", label: "Download", hint: "(CSV)", run: downloadList },
  ]);
};
let startRename = () => {};
function openRename() { startRename(); }
// Owner pages only: the title renames in place.
function wireTitleEdit() {
  if (!isEdit || $("#title").classList.contains("title-editable")) return;
  startRename = makeTitleEditable($("#title"), {
    max: 100,
    getText: () => listTitle,
    save: async (t, before) => {
      listTitle = t; document.title = `${listTitle} · NFA Wishlist`;
      try { await ownerRpc("owner_rename_list", { p_title: t }); }
      catch (err) { listTitle = before; renderHeader(true); toast("Couldn't rename. Try again."); }
    },
  });
}

const sortedItems = () => (isEdit ? [...items].sort(byPosition) : items);
function copyList() {
  const lines = [listTitle, ""];
  sortedItems().forEach((it, n) => {
    const price = nfaPriceText(it.price, it.currency, it.price_label);
    lines.push(`${n + 1}. ${it.name}${qtyOf(it) > 1 ? ` (${qtyOf(it)})` : ""}${price ? " — " + price : ""}`);
    if (it.description) lines.push(`   ${it.description}`);
    const link = shopLink(it);
    if (link) lines.push(`   ${link}`); else if (it.amazon_blocked) lines.push("   (Amazon link removed — find it at an independent shop)");
    lines.push("");
  });
  copyText(lines.join("\n").trim() + "\n", "List copied.");
}
function downloadList() {
  const cell = (v) => { let s = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  const rows = [["Name", "Description", "Price", "Currency", "How many", "Store", "Link"]];
  sortedItems().forEach((it) => rows.push([it.name, it.description || "", it.price_label || (it.price ?? ""), it.price_label ? "" : it.currency || "", qtyOf(it), it.amazon_blocked ? "" : it.store || "", shopLink(it)]));
  const csv = "﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = (listTitle.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "wishlist") + "-" + new Date().toISOString().slice(0, 10) + ".csv";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast("List downloaded.");
}

// ---------- friends: one-click "Mark as gifted" ----------
// No names. Marking returns a private token that only this browser keeps (localStorage), and only that
// token can undo it. Lost tokens (cleared browser data, other phone) just mean that mark can't be undone here.

const MINE_KEY = "nfa-purchases";      // { [itemId]: token }
const TIPS_KEY = "nfa-tips-hidden";    // { friends: true, owner: true } — tips line dismissed in this browser (Nov 26)
const VISIT_KEY = "nfa-visit";         // { slug, itemId, at } — last store page a friend opened from here
const store_ = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} },
};
const mine = () => store_.get(MINE_KEY) || {};
// Random code for this browser, sent with each mark so the server can apply the 3-marks-per-list limit
// for people who aren't signed in (migration 010). Only a salted hash is stored on the server.
const BROWSER_KEY = "nfa-browser";
function browserId() {
  let id = store_.get(BROWSER_KEY);
  if (typeof id !== "string" || id.length < 16) {
    id = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).replace(/-/g, "");
    store_.set(BROWSER_KEY, id);
  }
  return id;
}
const PENDING_MARK = "nfa-pending-mark"; // sessionStorage: {slug, itemId} to mark after signing in from the limit card
const setMine = (id, token) => { const m = mine(); if (token) m[id] = token; else delete m[id]; store_.set(MINE_KEY, m); };
// Items with a quantity can be marked more than once from one browser: then the entry is a list
// [{t: token, n: how many}] instead of one token string (one-of items keep the old format).
const myMarks = (id) => { const v = mine()[id]; return !v ? [] : typeof v === "string" ? [{ t: v, n: 1 }] : Array.isArray(v) ? v : []; };
const myCount = (id) => myMarks(id).reduce((s, m) => s + (Number(m.n) || 1), 0);
function addMark(id, t, n) { const m = mine(); m[id] = [...myMarks(id), { t, n }]; store_.set(MINE_KEY, m); }
function dropMark(id, t) { const left = myMarks(id).filter((m) => m.t !== t); const m = mine(); if (left.length) m[id] = left; else delete m[id]; store_.set(MINE_KEY, m); }
// Preview with Show gifted off: nothing is gifted. (Dec 16: no more "this browser's own marks", which
// leaked marks made here by another account, e.g. a friend or family member signed in on the same computer.)
function noneGifted(it) { it.gifted = 0; it.claimed = false; }
const cards = new Map();               // itemId → { node, it }

function wireClaim(node, it, part = null) {
  if (part !== "gifted" || !cards.has(it.id)) cards.set(it.id, { node, it });
  const token = mine()[it.id];
  if (part === "left") showUnclaimed(node, it);
  else if (part === "gifted") showClaimed(node, it, !!token);
  else if (it.claimed === true) showClaimed(node, it, !!token);
  else { if (token && !preview) setMine(it.id, null); showUnclaimed(node, it); }
  if (part && !giftedOf(it) && token && !preview) setMine(it.id, null); // marks cleared by the owner
  // (Preview shows everything as available while Show gifted is off, so it must not forget mark codes.)
  $(".buy", node).onclick = () => markPurchased(it);
  $(".unbuy", node).onclick = () => (part ? unmarkMine(it) : unmarkPurchased(it));
  $(".clear", node).onclick = () => clearGift(it);
  $(".clear", node).setAttribute("aria-label", `Undo: make ${it.name || "this item"} available to gift again`);
}
function showUnclaimed(node, it) {
  it.claimed = qtyOf(it) > 1 ? giftedOf(it) >= qtyOf(it) : false; // split items: true only when all are gifted
  node.classList.remove("claimed");
  $(".badge-out", node).hidden = it.in_stock !== false;
  $(".buy", node).hidden = false; $(".buy", node).disabled = false;
  $(".unbuy", node).hidden = true;
  $(".clear", node).hidden = true;
}
function showClaimed(node, it, isMine) {
  it.claimed = qtyOf(it) > 1 ? giftedOf(it) >= qtyOf(it) : true;
  node.classList.add("claimed");
  $(".badge-out", node).hidden = true; // stock doesn't matter once it's bought
  $(".buy", node).hidden = true;
  $(".unbuy", node).hidden = !isMine || managing || preview; $(".unbuy", node).disabled = false; // preview: Edit → Undo only
  $(".clear", node).hidden = !managing; $(".clear", node).disabled = false; // owner's preview, Edit on
}
// ---------- friends and family → their own wishlist (Nov 25, Step 1; Figma "Friends → users") ----------
// Header "Make a wishlist", a card after "Mark as gifted" (once per visit) and the footer.
// Chrome-type browsers on a computer go to the Chrome Web Store (nfawishlist.com/get); phones and
// Safari/Firefox go to the home page for now (Step 2 will let them start a list on the web).
const GROW_SEEN = "nfa-grow-seen"; // sessionStorage: card shown this visit
// iPhone app (Dec 14, live in the App Store). iPadOS Safari says "Macintosh", so also check for touch.
const APP_STORE = "https://apps.apple.com/us/app/nfa-wishlist/id6845801367";
function iosDevice() {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}
function androidDevice() { return /Android/i.test(navigator.userAgent); }
// Apple's badge, unchanged: black in light mode, white in dark mode.
function appBadge(big) {
  const pic = el("picture", {},
    el("source", { media: "(prefers-color-scheme: dark)", srcset: "img/app-store-white.svg" }),
    el("img", { src: "img/app-store-black.svg", alt: "Download on the App Store", width: "120", height: "40" }));
  const a = el("a", { class: "app-badge" + (big ? " big" : ""), href: APP_STORE }, pic);
  if (!iosDevice()) { a.target = "_blank"; a.rel = "noopener"; } // on iPhone it opens the App Store app
  return a;
}
function chromeComputer() {
  const ua = navigator.userAgent, uad = navigator.userAgentData;
  const mobile = uad ? uad.mobile : /Mobi|Android|iPhone|iPad|iPod/i.test(ua);
  return !mobile && /Chrome\//.test(ua); // Chrome, Edge, Brave, Arc… (iPhone Chrome says CriOS)
}
function growTarget() {
  if (iosDevice()) return { href: APP_STORE, app: true, card: "Want a wishlist like this for yourself? Get the free NFA Wishlist app for iPhone.", foot: "Get the free NFA Wishlist app for iPhone. Save gifts from small shops, share one link." };
  return chromeComputer()
    ? { href: "get", label: "Add to Chrome — free", card: "Want a wishlist like this for yourself? Save gifts from small shops with one right-click. It's free.", foot: "Save gifts from small shops with one right-click. Share one link. Free." }
    : { href: "./?start", label: "Make my own wishlist", card: "Want a wishlist like this for yourself? Save gifts from small shops and share one link. It's free.", foot: "Save gifts from small shops. Share one link. Free." };
}
function setupGrow(friendView) {
  const g = growTarget();
  $("#makeOwn").hidden = !friendView;
  $("#footGrow").hidden = !friendView;
  $("#footMade").hidden = friendView;
  if (!friendView) { $("#grow").hidden = true; return; }
  $("#makeOwn").href = $("#footGrowBtn").href = $("#growYes").href = g.href;
  $("#footGrowText").textContent = g.foot;
  $("#footGrowTitle").textContent = "Want a wishlist like this for yourself?";
  $("#growText").textContent = g.card;
  // iPhone/iPad (Dec 14): the App Store badge replaces the button on the card and in the footer.
  $("#footGrowBtn").hidden = $("#growYes").hidden = !!g.app;
  if (!g.app) $("#footGrowBtn").textContent = $("#growYes").textContent = g.label;
  setFootBadge(!!g.app);
  $("#growYes").parentNode.querySelectorAll(".app-badge").forEach((n) => n.remove());
  if (g.app) $("#growYes").after(appBadge());
  const badges = [...document.querySelectorAll("#footCta .app-badge, #grow .app-badge")];
  // The owner's preview shows the same links, but they don't leave the page.
  for (const a of [$("#makeOwn"), $("#footGrowBtn"), $("#growYes"), ...badges]) {
    a.onclick = (e) => {
      if (preview) { e.preventDefault(); toast("This is a preview. Friends and family go to the app store or the home page here."); return; }
      if (a.closest("#grow")) hideGrow();
    };
  }
}
function hideGrow() { $("#grow").hidden = true; }
$("#growNo").onclick = hideGrow;
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#grow").hidden) hideGrow(); });
function maybeShowGrow() {
  if (preview || isEdit) return;
  try { if (sessionStorage.getItem(GROW_SEEN)) return; sessionStorage.setItem(GROW_SEEN, "1"); } catch (e) { return; }
  // Wait for the "Marked as gifted" message to go, and never on top of another bottom card.
  let tries = 0;
  const show = () => {
    const busy = !$("#toast").hidden || !$("#ask").hidden || !$("#limit").hidden || !$("#howMany").hidden;
    if (busy) { if (++tries < 40) setTimeout(show, 400); return; }
    $("#grow").hidden = false;
    announce("You're so generous! Want a wishlist like this for yourself?");
  };
  setTimeout(show, 400);
}

// ---------- more than one of an item (migration 014; Figma "Quantity") ----------
// Marking asks "How many did you gift?" only when 2 or more are left; the list then splits into
// what's left and a Gifted card right away (re-rendered; Undo is on the message and on "✓ I gifted this").
async function markSome(it, n = null) {
  if (preview) return previewMarkInfo();
  const c = cards.get(it.id); if (!c) return;
  const left = qtyOf(it) - giftedOf(it);
  if (left <= 0) return;
  if (n == null && left >= 2) { showHowMany(it, left); return; }
  n = Math.min(left, Math.max(1, n || 1));
  if (!(await previewOk())) return;
  const buy = $(".buy", c.node);
  buy.disabled = true;
  try {
    const token = await rpc("mark_purchased", { p_slug: slug, p_item_id: it.id, p_browser: browserId(), p_qty: n });
    if (token === "limit") { buy.disabled = false; showLimit(it); return; }
    if (!token) { it.gifted = qtyOf(it); render(false); toast("Someone already got these."); return; }
    addMark(it.id, token, n);
    it.gifted = giftedOf(it) + n;
    render(false);
    toast("Marked as gifted.", () => undoMark(it, token, n));
    maybeShowGrow();
  } catch (e) {
    buy.disabled = false;
    toast(/owners cannot claim/i.test(e.message) ? "This is your own list." : "Couldn't save that. Try again.");
  }
}
// Undo one mark (the message's Undo).
async function undoMark(it, token, n) {
  if (!(await previewOk())) return;
  try {
    const ok = await rpc("unmark_purchased", { p_slug: slug, p_item_id: it.id, p_token: token });
    dropMark(it.id, token);
    if (ok) { it.gifted = Math.max(0, giftedOf(it) - n); toast("No longer marked as gifted."); }
    else toast("Couldn't undo that one.");
    render(false);
  } catch (e) { toast("Couldn't undo. Try again."); }
}
// "✓ I gifted this" on a split Gifted card: undo every mark this browser made on the item.
async function unmarkMine(it) {
  const marks = myMarks(it.id);
  if (!marks.length || !(await previewOk())) return;
  let undone = 0, failed = false;
  for (const m of marks) {
    try {
      if (await rpc("unmark_purchased", { p_slug: slug, p_item_id: it.id, p_token: m.t })) undone += Number(m.n) || 1;
      dropMark(it.id, m.t);
    } catch (e) { failed = true; }
  }
  it.gifted = Math.max(0, giftedOf(it) - undone);
  render(false);
  toast(failed ? "Couldn't undo. Try again." : undone ? "No longer marked as gifted." : "Couldn't undo that one.");
}
function showHowMany(it, left) {
  const c = cards.get(it.id);
  $("#ask").hidden = true; $("#limit").hidden = true;
  const st = stepper(1, left, "How many you gifted");
  $("#hmStep").textContent = "";
  $("#hmStep").append(st.el);
  $("#hmText").textContent = `${left} left to gift.`;
  $("#howMany").hidden = false;
  const close = (focusBack = true) => {
    $("#howMany").hidden = true;
    document.removeEventListener("keydown", onKey);
    const b = c && $(".buy", c.node);
    if (focusBack && b && b.isConnected && !b.hidden) b.focus({ preventScroll: false });
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  $("#hmNo").onclick = () => close();
  $("#hmYes").onclick = () => { const n = st.value(); close(false); markSome(it, n); };
  st.input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("#hmYes").click(); } });
  st.input.focus({ preventScroll: true });
  st.input.select();
}

async function markPurchased(it) {
  if (preview) return previewMarkInfo();
  if (qtyOf(it) > 1) return markSome(it);
  const c = cards.get(it.id); if (!c) return;
  if (!(await previewOk())) return;
  $(".buy", c.node).disabled = true;
  try {
    let token;
    try { token = await rpc("mark_purchased", { p_slug: slug, p_item_id: it.id, p_browser: browserId() }); }
    catch (e) {
      // Migration 010 not run yet: the server only knows the 2-argument version.
      if (!/could not find the function|PGRST202/i.test(e.message)) throw e;
      token = await rpc("mark_purchased", { p_slug: slug, p_item_id: it.id });
    }
    if (token === "limit") {         // 3 marks already from this browser: offer sign-in
      $(".buy", c.node).disabled = false;
      showLimit(it);
      return;
    }
    if (token) {
      setMine(it.id, token);
      showClaimed(c.node, it, true);
      toast("Marked as gifted.", () => unmarkPurchased(it));
      maybeShowGrow();
    } else {
      showClaimed(c.node, it, false);
      toast("Someone already got this one.");
    }
  } catch (e) {
    $(".buy", c.node).disabled = false;
    toast(/owners cannot claim/i.test(e.message) ? "This is your own list." : "Couldn't save that. Try again.");
  }
}
async function unmarkPurchased(it) {
  const c = cards.get(it.id); const token = mine()[it.id];
  if (!c || !token) return;
  if (!(await previewOk())) return;
  $(".unbuy", c.node).disabled = true;
  try {
    const ok = await rpc("unmark_purchased", { p_slug: slug, p_item_id: it.id, p_token: token });
    setMine(it.id, null);
    if (ok) { showUnclaimed(c.node, it); toast("No longer marked as gifted."); }
    else { showClaimed(c.node, it, false); toast("Couldn't undo that one."); }
  } catch (e) {
    $(".unbuy", c.node).disabled = false;
    toast("Couldn't undo. Try again.");
  }
}

// ---------- owner: Preview & manage (migration 012) ----------
// The owner chose to peek: Show gifted asks first, then shows the real Gifted section. Edit puts
// Undo under every gifted item (clears all marks on it + the owner's "received"); the card stays put.

function previewUrl(on) {
  const u = new URL(location.href);
  if (on) u.searchParams.set("preview", "1"); else u.searchParams.delete("preview");
  return u.toString();
}
function setupPreview() {
  $("#previewBar").hidden = false;
  $("#previewBack").href = previewUrl(false);
  updatePreviewBar();
}
function updatePreviewBar() {
  $("#showGifted").setAttribute("aria-checked", String(showGifted));
}
async function clearGift(it) {
  const c = cards.get(it.id); if (!c) return;
  const ok = await confirmBox({
    title: "Make this available again?",
    text: `${it.name || "This item"} will show as available to gift. If someone already bought it, you might receive it twice.`,
    yes: "Make available",
  });
  if (!ok) return;
  const btn = $(".clear", c.node);
  btn.disabled = true;
  try {
    if (!(await ownerRpc("owner_clear_gifted", { p_item_id: it.id }))) throw new Error("not saved");
    setMine(it.id, null);
    if (qtyOf(it) > 1) { // split cards: all of them go back to the list
      it.gifted = 0;
      render(false);
      toast("Available to gift again.");
      const back = cards.get(it.id); if (back) $(".buy", back.node).focus();
      return;
    }
    showUnclaimed(c.node, it); // full colour, "Mark as gifted" again; stays in place until reload
    toast("Available to gift again.");
    $(".buy", c.node).focus();
  } catch (e) {
    btn.disabled = false;
    toast("Couldn't change that. Try again.");
  }
}
function setManaging(on) {
  managing = on;
  const b = $("#manageBtn");
  b.textContent = on ? "Done" : "Edit";
  b.setAttribute("aria-pressed", String(on));
  for (const { node, it } of cards.values()) if (it.claimed && node.isConnected) showClaimed(node, it, !!mine()[it.id]);
  if (items.some((it) => qtyOf(it) > 1)) render(false); // split Gifted cards aren't in `cards`
}
$("#manageBtn").onclick = async () => {
  if (managing) { setManaging(false); return; }
  const ok = await confirmBox({
    title: "Edit gifted items?",
    text: "These are items friends and family marked as gifted. If you undo a gift, it will be available to gift again.",
    yes: "OK",
  });
  if (!ok) return;
  previewWarned = true; // they've just been told changes here are real
  setManaging(true);
};
async function setShowGifted(on) {
  const sw = $("#showGifted");
  sw.disabled = true;
  try {
    if (on) {
      // How many of each item are gifted (migration 014); older servers only list fully gifted ids.
      let counts = null;
      try { counts = await ownerRpc("owner_gifted_counts", {}); }
      catch (e) { if (!/could not find the function|PGRST202/i.test(e.message)) throw e; }
      if (counts && typeof counts === "object" && !Array.isArray(counts)) {
        items.forEach((it) => { it.gifted = Math.min(qtyOf(it), Number(counts[it.id]) || 0); it.claimed = it.gifted >= qtyOf(it); });
      } else {
        const ids = await ownerRpc("owner_gifted", {});
        if (!Array.isArray(ids)) throw new Error("no data");
        const gifted = new Set(ids);
        items.forEach((it) => { it.claimed = gifted.has(it.id); it.gifted = it.claimed ? qtyOf(it) : 0; });
      }
    } else {
      items.forEach(noneGifted);
    }
    showGifted = on;
    setManaging(false);
    updatePreviewBar();
    render(false);
    announce(on ? "Showing what's been gifted." : "Gifted items hidden.");
  } catch (e) {
    toast("Couldn't load what's been gifted. Try again.");
  } finally {
    sw.disabled = false;
  }
}
// One confirm box for the preview (#peek): resolves true for the main button; Cancel, Escape or a
// click outside → false. Focus goes back to whatever opened it.
let confirmDone = null;
function confirmBox({ title, text, yes, cancel = true }) {
  if (confirmDone) confirmDone(false);
  const back = document.activeElement;
  $("#peekTitle").textContent = title;
  $("#peekText").textContent = text;
  $("#peekYes").textContent = yes;
  $("#peekNo").hidden = !cancel; // info only: just the one button
  const scrim = $("#peekScrim");
  scrim.hidden = false;
  requestAnimationFrame(() => scrim.classList.add("on"));
  $("#peek").hidden = false;
  (cancel ? $("#peekNo") : $("#peekYes")).focus();
  document.addEventListener("keydown", peekKeys);
  return new Promise((resolve) => {
    confirmDone = (ok) => {
      confirmDone = null;
      scrim.classList.remove("on");
      scrim.hidden = true;
      $("#peek").hidden = true;
      document.removeEventListener("keydown", peekKeys);
      if (back && back.isConnected) back.focus();
      resolve(ok);
    };
  });
}
function peekKeys(e) {
  if (e.key === "Escape") { e.preventDefault(); confirmDone && confirmDone(false); return; }
  if (e.key !== "Tab") return;
  const a = $("#peekNo"), b = $("#peekYes");
  if (a.hidden) { e.preventDefault(); b.focus(); return; }
  if (e.shiftKey && document.activeElement === a) { e.preventDefault(); b.focus(); }
  else if (!e.shiftKey && document.activeElement === b) { e.preventDefault(); a.focus(); }
}
$("#peekNo").onclick = () => confirmDone && confirmDone(false);
$("#peekScrim").onclick = () => confirmDone && confirmDone(false);
$("#peekYes").onclick = () => confirmDone && confirmDone(true);

// Spoiler warning before showing what was gifted.
$("#showGifted").onclick = async () => {
  if (showGifted) { setShowGifted(false); return; }
  const ok = await confirmBox({
    title: "Show what was gifted?",
    text: "This might spoil your surprise. You'll see which items friends and family marked as gifted.",
    yes: "Show gifted",
  });
  if (ok) setShowGifted(true);
};
// Preview: Mark as gifted only explains (Dec 16, Sean). Nothing is saved.
function previewMarkInfo() {
  return confirmBox({
    title: "This is a preview",
    text: "Friends and family tap Mark as gifted when they get something, so nobody doubles up. You can't mark gifts on your own list.",
    yes: "OK",
    cancel: false,
  });
}
// First change in a preview visit: remind them it's live for friends and family (once per visit).
let previewWarned = false;
async function previewOk() {
  if (!preview || previewWarned) return true;
  const ok = await confirmBox({
    title: "This is a preview",
    text: "Anything you change here is visible to friends and family.",
    yes: "OK",
  });
  if (ok) previewWarned = true;
  return ok;
}

// Remember which store page a friend opened, so coming back can ask "Did you buy …?"
function recordVisit(it, owner) {
  if (!owner && !isEdit && !preview && !it.claimed) store_.set(VISIT_KEY, { slug, itemId: it.id, at: Date.now() });
}
function visitStore(it, link, owner) {
  recordVisit(it, owner);
  openNewTab(link);
}
const ASK_MIN_MS = 4000;                 // ignore quick tab flips
const ASK_MAX_MS = 3 * 24 * 3600 * 1000; // forget after 3 days
// ---------- gift-mark limit card ----------
function showLimit(it) {
  const c = cards.get(it.id); if (!c) return;
  $("#ask").hidden = true;
  const img = $("#limitImg"), src = imageLink(it);
  if (src) { img.src = src; img.hidden = false; img.onerror = () => { img.hidden = true; }; } else img.hidden = true;
  $("#limit").hidden = false;
  const close = () => {
    $("#limit").hidden = true;
    document.removeEventListener("keydown", onKey);
    const b = $(".buy", c.node); if (b && !b.hidden) b.focus({ preventScroll: false });
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  $("#limitNo").onclick = close;
  $("#limitYes").onclick = () => openSignIn({
    before: () => { try { sessionStorage.setItem(PENDING_MARK, JSON.stringify({ slug, itemId: it.id })); } catch (e) {} },
  });
  $("#limitYes").focus({ preventScroll: true });
}
// Back from signing in on the limit card: mark the item they were trying to mark.
function resumePendingMark() {
  let p = null;
  try { p = JSON.parse(sessionStorage.getItem(PENDING_MARK) || "null"); sessionStorage.removeItem(PENDING_MARK); } catch (e) {}
  if (!p || p.slug !== slug || !NFAAuth.user() || isEdit || preview || document.body.classList.contains("owner-view")) return;
  const c = cards.get(p.itemId);
  if (c && !c.it.claimed) markPurchased(c.it);
}

function maybeAsk() {
  if (isEdit || preview || document.body.classList.contains("owner-view") || !$("#ask").hidden || !$("#limit").hidden || !$("#howMany").hidden) return;
  const v = store_.get(VISIT_KEY);
  if (!v || v.slug !== slug) return;
  const age = Date.now() - v.at;
  if (age > ASK_MAX_MS) { store_.del(VISIT_KEY); return; }
  if (age < ASK_MIN_MS) return;
  const c = cards.get(v.itemId);
  if (!c || c.it.claimed) { store_.del(VISIT_KEY); return; }
  store_.del(VISIT_KEY);                  // ask once
  $("#askText").textContent = `Did you buy ${c.it.name || "this"}?`;
  const img = $("#askImg"), src = imageLink(c.it);
  if (src) { img.src = src; img.hidden = false; img.onerror = () => { img.hidden = true; }; } else img.hidden = true;
  $("#ask").hidden = false;
  // After answering, keyboard focus goes back to that item (not the top of the page).
  const back = (sel) => { const el = $(sel, c.node) || $(".media-link", c.node); if (el && !el.hidden) el.focus({ preventScroll: false }); };
  $("#askYes").onclick = async () => { $("#ask").hidden = true; await markPurchased(c.it); back(".unbuy"); };
  $("#askNo").onclick = () => { $("#ask").hidden = true; back(".buy"); };
  $("#askYes").focus({ preventScroll: true });
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") maybeAsk(); });
window.addEventListener("focus", maybeAsk);

// ---------- "is this my own list?" (surprise protection for the friends link) ----------
// The website has no sign-in, so it can't ask the server. Two courtesy checks instead:
//   1. this browser has opened the list's private edit link before (localStorage), or
//   2. the NFA extension in this Chrome says the list is yours (externally_connectable message).
// If either says yes, the friends link shows the owner view: no purchases, no buttons.
const OWNED_KEY = "nfa-owned";          // [slug, …] lists whose edit link was opened in this browser
const NOT_MINE_KEY = "nfa-not-mine"; // [slug, …] lists this browser should treat as friends and family
function rememberMyList(s) {
  const owned = store_.get(OWNED_KEY) || [];
  if (!owned.includes(s)) store_.set(OWNED_KEY, [...owned, s].slice(-20));
  store_.set(NOT_MINE_KEY, (store_.get(NOT_MINE_KEY) || []).filter((x) => x !== s)); // opened as owner again
}
// "Not your list? View as friends and family" (e.g. a shared family computer): forget this browser's claim.
function forgetMyList(s) {
  store_.set(OWNED_KEY, (store_.get(OWNED_KEY) || []).filter((x) => x !== s));
  const nm = store_.get(NOT_MINE_KEY) || [];
  if (!nm.includes(s)) store_.set(NOT_MINE_KEY, [...nm, s].slice(-20));
}
async function isMyList(s) {
  if ((store_.get(NOT_MINE_KEY) || []).includes(s)) return false;
  if ((store_.get(OWNED_KEY) || []).includes(s)) return true;
  const ids = (NFA_CONFIG.extensionIds || []);
  const rt = window.chrome && chrome.runtime && chrome.runtime.sendMessage ? chrome.runtime : null;
  if (!rt || !ids.length) return false;
  const ask = (id) => new Promise((resolve) => {
    setTimeout(() => resolve(false), 1000); // extension missing or asleep: don't hold up the page
    try {
      rt.sendMessage(id, { type: "nfa-owns", slug: s }, (r) => { void chrome.runtime.lastError; resolve(!!(r && r.owns === true)); });
    } catch (e) { resolve(false); }
  });
  const mine = (await Promise.all(ids.map(ask))).some(Boolean);
  if (mine) rememberMyList(s);
  return mine;
}

// The NFA extension in this Chrome is signed in with Google but this site isn't: sign the site in too.
async function maybeAutoSignIn() {
  if (NFAAuth.user()) return;
  const ids = NFA_CONFIG.extensionIds || [];
  const rt = window.chrome && chrome.runtime && chrome.runtime.sendMessage ? chrome.runtime : null;
  if (!rt || !ids.length) return;
  for (const id of ids) {
    const a = await new Promise((resolve) => {
      setTimeout(() => resolve(null), 1000);
      try { rt.sendMessage(id, { type: "nfa-account" }, (r) => { void chrome.runtime.lastError; resolve(r || null); }); }
      catch (e) { resolve(null); }
    });
    if (a && a.signedIn && a.google !== false) { NFAAuth.autoSignIn(typeof a.email === "string" ? a.email : ""); return; }
    // Signed in there with an email code: can't be repeated silently, so the email dialog comes prefilled (Nov 24).
    if (a && a.signedIn && a.google === false && typeof a.email === "string" && a.email.length <= 254) { extEmail = a.email; return; }
  }
}
var extEmail = ""; // the NFA extension's email-code account, if any

// Loading: grey placeholder title + cards until the list arrives (list links only, never the home page).
// "Loading the list…" stays for screen readers; setState() removes all of it.
function showSkeleton() {
  const sk = document.createElement("div");
  sk.id = "skeleton";
  sk.className = "skeleton";
  sk.setAttribute("aria-hidden", "true");
  const bar = (cls) => { const d = document.createElement("div"); d.className = `sk ${cls}`; return d; };
  sk.append(bar("sk-title"), bar("sk-line"));
  const grid = document.createElement("div");
  grid.className = "grid";
  for (let n = 0; n < 8; n++) {
    const c = document.createElement("div");
    c.className = "sk-card";
    c.append(bar("sk-media"), bar("sk-name"), bar("sk-desc"), bar("sk-price"));
    grid.appendChild(c);
  }
  sk.appendChild(grid);
  $("#state").classList.add("sr-only");
  $("#state").after(sk);
}
if (slug) showSkeleton();
// ---------- owner page: show changes made in the extension (Sean, Dec 3) ----------
// The page used to load the list once. Now your own list checks the server again when you come back to the tab or
// click into the page (at most every 4 s), and redraws only if something changed and you're not in the middle of
// something (dragging, typing, a menu, Add / Edit item, How many).
let lastRefresh = 0, refreshing = false;
const ownerBusy = () => {
  const a = document.activeElement;
  return !!dragged || !!$("#newItem") || !$("#menu").hidden || !!document.querySelector(".qty-edit, .editing")
    || !!(a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)));
};
const itemsKey = (list) => JSON.stringify([...list].sort((a, b) => String(a.id).localeCompare(String(b.id)))
  .map((i) => [i.id, i.name, i.description, i.price, i.currency, i.price_label, i.image, i.url, i.position, i.hidden, i.owned, i.quantity]));
async function refreshOwnerList() {
  if (!isEdit || preview || refreshing || document.visibilityState !== "visible" || Date.now() - lastRefresh < 4000 || ownerBusy()) return;
  refreshing = true; lastRefresh = Date.now();
  try {
    const data = await ownerRpc("owner_list", {});
    if (!data || !Array.isArray(data.items) || ownerBusy()) return;
    if (data.title && data.title !== listTitle && !$("#title").isContentEditable) { listTitle = data.title; $("#title").textContent = listTitle; document.title = `${listTitle} · NFA Wishlist`; }
    if (itemsKey(data.items) !== itemsKey(items)) { items = data.items; render(true); }
  } catch (e) {} finally { refreshing = false; }
}
document.addEventListener("visibilitychange", refreshOwnerList);
window.addEventListener("focus", refreshOwnerList);

load();


// ---------- note + shipping address (migration 007) ----------
// Both optional. The server decides what each viewer may see (list_details); the owner reads and
// saves everything with the edit token (owner_details / owner_set_details). Plain text only.
let details = null; // owner: {note, note_visibility, address, address_visibility}; friends: {note, address, address_locked}
const SHIP_OPEN = "nfa-open-ship"; // sessionStorage: reopen the address after signing in to see it
const PIN = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';
const LOCK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
function setIcon(el, svgText) { // our own constant SVG, parsed as SVG (no page data involved)
  el.textContent = "";
  el.appendChild(new DOMParser().parseFromString(svgText, "image/svg+xml").documentElement);
}

async function loadDetails() {
  // Preview: ask as a signed-out guest, so the note and address show exactly as friends and family see them.
  try { details = isEdit ? await ownerRpc("owner_details", {}) : await rpc("list_details", { p_slug: slug }, preview); }
  catch (e) { details = null; } // not set up on the server yet: simply no note or address
  renderDetails();
  // Dec 9 (Sean): no more auto-opening the note / address form on the first visit (it hid + Add item).
  // Option A (Figma "Add item on first visit (Dec 9)"): the note and address stay in ⋯ → Add note / address.
}

// ---------- owner: the note under the title (Nov 26) ----------
// Clicking it opens the note + address form (Save / Cancel). No note: nothing shows (the form opens on first visit).
let noteWired = false;
function wireNoteEdit() {
  // Click the note → the full note + address form opens (Save / Cancel), instead of editing in place
  // (Sean, Nov 26: the in-place focus ring got cut off at the top).
  if (noteWired) return;
  noteWired = true;
  const el = $("#noteText");
  el.classList.add("note-editable");
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  el.setAttribute("aria-label", "Edit note and shipping address");
  el.title = "Click to edit";
  const open = () => {
    openDetails();
    const t = $("#noteInput");
    t.setSelectionRange(t.value.length, t.value.length);
  };
  el.addEventListener("click", open);
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
  });
}

// What shows under the title. The owner sees what friends could see (not "Don't show it" ones).
function renderDetails() {
  const d = details || {};
  const editing = !$("#detailsForm").hidden;
  const ownerData = "note_visibility" in d;
  const note = (d.note || "").trim();
  const noteShown = note && !(ownerData && d.note_visibility === "hidden");
  const recipient = (d.recipient_name || "").trim(), street = (d.address || "").trim();
  const dnotes = (d.delivery_notes || "").trim();
  const addr = [recipient, street].filter(Boolean).join("\n");
  const addrShown = addr && !(ownerData && d.address_visibility === "hidden");
  const copyAll = [addr, dnotes && `Delivery notes: ${dnotes}`].filter(Boolean).join("\n");
  const locked = !addrShown && d.address_locked === true;

  // Owner: the note is editable right here (no ✕: to remove it, clear the text; Sean, Nov 26); empty shows the prompt (unless they hid it). Friends: just the note.
  const ownerNote = isEdit && ownerData;
  if (!$("#noteText").isContentEditable) $("#noteText").textContent = ownerNote ? note : (noteShown ? note : "");
  const addrOnly = $("#detailsForm").classList.contains("addr-only"); // opened from the address row: the note stays as text
  $("#noteRow").hidden = (editing && !addrOnly) || (ownerNote ? !note : !noteShown);
  if (ownerNote) wireNoteEdit();

  const ship = $("#ship");
  ship.hidden = editing || !(addrShown || locked);
  if (!ship.hidden) {
    setIcon($("#shipIcon"), locked ? LOCK : PIN);
    $("#shipCopy").hidden = !addrShown || isEdit; // your own address: nothing to copy (Nov 29)
    $("#shipChev").setAttribute("aria-label", isEdit ? "Edit shipping address" : isShipOpen() ? "Hide shipping address" : "Show shipping address");
    $("#shipCopy").onclick = () => copyText(copyAll, "Address copied.");
    const body = $("#shipBody");
    body.textContent = "";
    body.classList.toggle("locked", !addrShown); // signed out: the text lines up with the lock icon
    if (addrShown) {
      const a = document.createElement("address");
      a.textContent = addr;
      body.appendChild(a);
      if (dnotes) { const p = document.createElement("p"); p.className = "ship-line ship-muted"; p.textContent = `Delivery notes: ${dnotes}`; body.appendChild(p); }
    } else {
      const p = document.createElement("p");
      p.className = "ship-muted";
      p.textContent = "Address shared with anyone signed in"; // one line on phones (Sean, Nov 29)
      const b = document.createElement("button");
      b.type = "button"; b.className = "btn-save"; b.textContent = "Sign in"; // one pill → the sign-in chooser (Dec 16)
      b.onclick = () => {
        if (preview) { toast("This is a preview. Friends and family sign in here to see your address."); return; }
        openSignIn({ before: () => { try { sessionStorage.setItem(SHIP_OPEN, "1"); } catch (e) {} } });
      };
      const row = document.createElement("div");
      row.className = "ship-signin form-actions"; // Save/Cancel pattern: email link, then the Google pill on the far right
      row.append(b);
      body.append(p, row);
    }
    let reopen = false;
    try { reopen = sessionStorage.getItem(SHIP_OPEN) === "1" && addrShown; if (reopen) sessionStorage.removeItem(SHIP_OPEN); } catch (e) {}
    setShipOpen(!isEdit && (reopen || isShipOpen())); // closed by default; stays as the viewer left it (owner: always closed, it opens the editor)
    if (isEdit) $("#shipChev").setAttribute("aria-label", "Edit shipping address");
  }
  // Owner (not the preview): + Add item beside the address (I7). Dec 9: it stays visible under the full note +
  // address form too. An empty list has none: the dashed "Your list is empty" card has its own Add a gift.
  $("#addItemBtn").hidden = !isEdit || !items.length;
  $("#details").hidden = $("#noteRow").hidden && ship.hidden && !editing && $("#addItemBtn").hidden;
}
const isShipOpen = () => $("#shipToggle").getAttribute("aria-expanded") === "true";
function setShipOpen(open) {
  $("#shipBody").hidden = !open;
  ["#shipToggle", "#shipChev"].forEach((s) => $(s).setAttribute("aria-expanded", String(open)));
  $("#shipChev").classList.toggle("open", open);
  $("#shipChev").setAttribute("aria-label", open ? "Hide shipping address" : "Show shipping address");
}
// Owner's own page: the row opens the address editor itself (note + address form, address part open),
// no read-only view, no Copy (Sean, Nov 29). Friends and family and the preview keep open/close + Copy.
$("#addItemBtn").onclick = () => openNewItem();
function openShipEditor() {
  openDetails({ focus: false });
  $("#detailsForm").classList.add("addr-only"); // just the address part; the note keeps showing as text above
  renderDetails();
  setAddrOpen(true);
  $("#recipientInput").focus({ preventScroll: true });
  // Bring "Shipping address" to just under the sticky header (scrollIntoView would tuck it under it).
  // Show the note + the whole address form if they fit; otherwise start at the address card, with the
  // note's last line fully under the header (nothing half-cut peeking out). No scroll if it's all visible (Nov 29).
  const head = $("#head").offsetHeight, view = window.innerHeight;
  const box = $("#addrToggle").closest(".edit-block") || $("#addrToggle");
  const abs = (n) => n.getBoundingClientRect().top + window.scrollY;
  const cardTop = abs(box), formEnd = $("#detailsForm").getBoundingClientRect().bottom + window.scrollY;
  const first = $("#noteRow").hidden ? box : $("#details");
  if (abs(first) - window.scrollY >= head + 12 && formEnd - window.scrollY <= view - 8) return;
  let top = abs(first) - head - 16;
  if (formEnd - top > view - 8) top = cardTop - head - 12; // 12px = the gap between the note and the card
  window.scrollTo({ top: Math.max(0, top), behavior: reduceMotion() ? "auto" : "smooth" });
}
$("#shipToggle").onclick = () => (isEdit ? openShipEditor() : setShipOpen(!isShipOpen()));
$("#shipChev").onclick = () => (isEdit ? openShipEditor() : setShipOpen(!isShipOpen()));

// Owner: ⋯ → Add note / address
const radio = (name, value) => { const r = document.querySelector(`input[name="${name}"][value="${value}"]`); if (r) r.checked = true; };
const radioValue = (name) => (document.querySelector(`input[name="${name}"]:checked`) || {}).value;
function setAddrOpen(open) {
  $("#addrPanel").hidden = !open;
  $("#addrToggle").setAttribute("aria-expanded", String(open));
  $("#addrToggle").classList.toggle("open", open);
}
function openDetails({ focus = true } = {}) {
  const d = details || {};
  $("#noteInput").value = d.note || "";
  radio("noteVis", d.note_visibility || "public");
  $("#recipientInput").value = d.recipient_name || "";
  $("#addrInput").value = d.address || "";
  $("#deliveryInput").value = d.delivery_notes || "";
  const lbl = $("#addrToggleLabel");
  lbl.textContent = "";
  if (d.address || d.recipient_name) lbl.append("Shipping address");
  else { lbl.append("Add shipping address "); const o = document.createElement("span"); o.className = "opt"; o.textContent = "(optional)"; lbl.append(o); }
  setAddrOpen(false); // closed until the owner opens it
  $("#detailsForm").classList.remove("addr-only");
  $("#detailsForm").hidden = false;
  renderDetails();
  if (focus) $("#noteInput").focus();
}
function closeDetails() {
  $("#detailsForm").hidden = true;
  $("#detailsForm").classList.remove("addr-only");
  renderDetails();
  $("#listMenuBtn").focus();
}
$("#addrToggle").onclick = () => {
  // Opened from the address row (address only): closing it closes the whole editor, like Cancel (Sean, Nov 29).
  if ($("#detailsForm").classList.contains("addr-only") && !$("#addrPanel").hidden) { closeDetails(); $("#shipToggle").focus(); return; }
  setAddrOpen($("#addrPanel").hidden); if (!$("#addrPanel").hidden) $("#recipientInput").focus();
};
$("#detailsCancel").onclick = closeDetails;
// Keyboard: Return saves (Shift+Return = new line in the note). The address box keeps Return for new
// lines; ⌘/Ctrl+Return saves from anywhere. Escape cancels. (Single-line boxes submit on Return natively.)
$("#detailsForm").addEventListener("keydown", (e) => {
  if (e.isComposing) return; // typing with an input method (e.g. Japanese): Return confirms the text
  if (e.key === "Escape") { e.preventDefault(); closeDetails(); return; }
  if (e.key !== "Enter") return;
  const inAddress = e.target.id === "addrInput";
  if (e.metaKey || e.ctrlKey || (e.target.id === "noteInput" && !e.shiftKey) || (!inAddress && e.target.tagName === "TEXTAREA" && !e.shiftKey)) {
    e.preventDefault();
    $("#detailsForm").requestSubmit();
  }
});
let savingDetails = false;
$("#detailsForm").onsubmit = async (e) => {
  e.preventDefault();
  if (savingDetails) return;
  savingDetails = true;
  const next = {
    note: $("#noteInput").value.trim().slice(0, 500), note_visibility: radioValue("noteVis") || "public",
    recipient_name: $("#recipientInput").value.replace(/\s+/g, " ").trim().slice(0, 100),
    address: $("#addrInput").value.trim().slice(0, 400),
    delivery_notes: $("#deliveryInput").value.replace(/\s+/g, " ").trim().slice(0, 300),
    address_visibility: "signed_in", // always: anyone who signs in (Sean, Nov 22; "Private lists coming soon!")
  };
  try {
    const ok = await ownerRpc("owner_set_details", {
      p_note: next.note, p_note_visibility: next.note_visibility,
      p_recipient_name: next.recipient_name, p_address: next.address,
      p_delivery_notes: next.delivery_notes, p_address_visibility: next.address_visibility,
    });
    if (!ok) throw new Error("not saved");
    details = { ...next, note: next.note || null, address: next.address || null, recipient_name: next.recipient_name || null,
      delivery_notes: next.delivery_notes || null };
    closeDetails();
    toast("Saved.");
  } catch (e) {
    toast("Couldn't save. Check your connection and try again.");
  } finally {
    savingDetails = false;
  }
};


// ---------- owner: ⋯ → Add item (your own item, not saved from a shop) ----------
// A blank card at the top of the list: photo (upload; needs Google sign-in), name, link (optional),
// description, price. Saved with owner_restore_item (inserts an item with our own id). Photos are
// resized to ≤1600px JPEG in the browser and uploaded to Storage bucket item-photos/<user id>/ (migration 008).
const PHOTO_BUCKET = "item-photos";
let newItemPhoto = null; // Blob ready to upload

// Nov 25 (Figma "Add item"): a dialog, not a card in the grid. Phones: a sheet from the bottom, nearly full
// height; computers: centered. The photo box (4:5) takes whatever height the fields leave; Cancel / Add to list
// stay at the bottom. Escape or Cancel closes; a click outside closes only while the form is still empty.
// Nov 28 (Sean): card ⋯ → Edit details opens the same dialog filled in ("Edit item" / Save), so photo, link and
// how many can be changed too, not just the text on the card. Saved with owner_update_item (migration 015).
let newItemBack = null;
let editingItem = null; // the item being edited, or null when adding
let newItemStart = "";  // the form's values when it opened (a click outside closes only if nothing changed)
function openNewItem(it = null) {
  if ($("#newItem")) { $(editingItem ? "#niName" : "#niLink").focus(); return; }
  newItemBack = document.activeElement;
  editingItem = it;
  const scrim = el("div", { class: "scrim scrim-top", id: "newItemScrim", "aria-hidden": "true" });
  scrim.onclick = () => { if (!newItemDirty()) closeNewItem(); };
  const dlg = buildNewItemCard(it);
  document.body.append(scrim, dlg);
  lockPageScroll();
  if (window.visualViewport) { visualViewport.addEventListener("resize", fitSheetToKeyboard); visualViewport.addEventListener("scroll", fitSheetToKeyboard); }
  requestAnimationFrame(() => scrim.classList.add("on"));
  document.addEventListener("keydown", newItemKeys, true);
  newItemStart = newItemValues();
  markDescMore($("#niDesc"));
  // Adding: start in the top field, Link (optional, so it's easy to skip). Editing: the name. (Sean, Nov 29)
  const nm = $("#niName");
  if (it) { nm.focus(); nm.setSelectionRange(nm.value.length, nm.value.length); }
  else $("#niLink").focus();
}
const newItemValues = () => ["niName", "niLink", "niDesc", "niPrice", "niCurrency", "niQty"].map((id) => ($("#" + id) ? $("#" + id).value.trim() : "")).join("\u0001");
function newItemDirty() {
  return !!(newItemPhoto || newItemValues() !== newItemStart);
}
function newItemKeys(e) {
  if (!$("#newItem")) return;
  if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); closeNewItem(); return; }
  if (e.key !== "Tab") return;
  const f = [...$("#newItem").querySelectorAll("input, textarea, select, button, label.new-photo")].filter((x) => !x.disabled && x.offsetParent && !x.classList.contains("sr-only"));
  if (!f.length) return;
  if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
  else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
}
function teardownNewItem() {
  const n = $("#newItem"), sc = $("#newItemScrim");
  if (n) n.remove();
  if (sc) sc.remove();
  newItemPhoto = null;
  editingItem = null;
  stopFill(false);
  fetchedImage = null; autoFilled = {}; lastFilledUrl = "";
  if (window.visualViewport) { visualViewport.removeEventListener("resize", fitSheetToKeyboard); visualViewport.removeEventListener("scroll", fitSheetToKeyboard); }
  unlockPageScroll();
  document.removeEventListener("keydown", newItemKeys, true);
}
// Phones: while the on-screen keyboard is open, fit the sheet into the visible area above it (the photo shrinks
// first, the form scrolls), so Cancel / Add to list sit just above the keyboard (Nov 25).
function fitSheetToKeyboard() {
  const d = $("#newItem"), vv = window.visualViewport;
  if (!d || !vv) return;
  const keyboard = matchMedia("(max-width: 560px)").matches && vv.height < window.innerHeight - 80;
  if (keyboard) {
    d.style.top = `${Math.round(vv.offsetTop + 8)}px`;
    d.style.bottom = "auto";
    d.style.height = `${Math.round(vv.height - 8)}px`;
  } else {
    d.style.top = d.style.bottom = d.style.height = "";
  }
}
// iPhone Safari ignores overflow:hidden for touch scrolling, so pin the page (position: fixed, offset by the
// current scroll) while a dialog is open, and put the scroll back where it was afterwards (Nov 25).
let lockedScrollY = null;
function lockPageScroll() {
  if (lockedScrollY !== null) return;
  lockedScrollY = window.scrollY;
  document.body.style.top = `-${lockedScrollY}px`;
  document.documentElement.classList.add("modal-open");
}
function unlockPageScroll() {
  if (lockedScrollY === null) return;
  const y = lockedScrollY; lockedScrollY = null;
  document.documentElement.classList.remove("modal-open");
  document.body.style.top = "";
  window.scrollTo(0, y);
}

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k in n && typeof v !== "string") n[k] = v;
    else n.setAttribute(k, v);
  }
  kids.forEach((c) => c && n.append(c));
  return n;
}

function buildNewItemCard(it = null) {
  newItemPhoto = null;
  const photoNow = it ? imageLink(it) : "";
  let signInUnder = null;
  const signedIn = !!NFAAuth.user();
  const card = el("section", { class: "dialog add-dialog", id: "newItem", role: "dialog", "aria-modal": "true", "aria-labelledby": "niTitle" });

  // Photo
  const media = el("div", { class: "new-media" });
  const preview = el("img", { class: "img", alt: "", hidden: true });
  const file = el("input", { type: "file", id: "niPhoto", accept: "image/jpeg,image/png,image/webp", class: "sr-only" });
  const pick = el("label", { class: "new-photo", for: "niPhoto" },
    el("span", { class: "new-photo-icon", "aria-hidden": "true", text: "+" }),
    el("span", { class: "new-photo-label", text: "Add photo" }));
  if (photoNow) {
    preview.src = photoNow; preview.hidden = false; preview.alt = `Photo of ${it.name || "this item"}`;
    pick.classList.add("has-photo");
    $(".new-photo-label", pick).textContent = "Change photo";
  }
  const photoWrap = el("div", { class: "new-photo-wrap" }, media);
  if (signedIn) {
    file.onchange = async () => {
      const f = file.files && file.files[0];
      if (!f) return;
      try {
        const { blob, dataUrl } = await shrinkPhoto(f);
        newItemPhoto = blob;
        preview.src = dataUrl; preview.hidden = false; preview.alt = "Photo for the new item";
        setPick(true);
      } catch (e) {
        toast("Couldn't use that photo. Try a JPG or PNG.");
      }
    };
    media.append(preview);
    if (photoNow) { photoWrap.append(file, pick); photoWrap.classList.add("side-pick"); } else media.append(file, pick);
  } else {
    const b = el("button", { type: "button", class: "text-link", text: photoNow ? "Sign in to change the photo" : "Sign in to add a photo", "aria-haspopup": "dialog" });
    b.onclick = (e) => { e.stopPropagation(); openSignIn(); };
    // Editing an item with a photo: show the photo, with the sign-in link under it (too narrow to sit on top).
    if (photoNow) { media.append(preview); signInUnder = b; }
    else media.append(preview, el("div", { class: "new-photo new-photo-off" }, b));
  }

  // Fields
  const field = (id, label, input, extra) => el("div", { class: "new-field" }, el("label", { for: id, text: label }), input, extra);
  const host = (input) => el("div", { class: "orb-host" }, input); // room for the "waiting" orbs (Add from link)
  const name = el("input", { id: "niName", type: "text", maxlength: "200", autocomplete: "off" });
  const link = el("input", { id: "niLink", type: "url", maxlength: "2000", placeholder: "https://", autocomplete: "off" });
  const desc = el("textarea", { id: "niDesc", rows: "2", maxlength: "1000" });
  const price = el("input", { id: "niPrice", type: "text", maxlength: "40", placeholder: "e.g. 24", autocomplete: "off" });
  const cur = el("select", { id: "niCurrency", "aria-label": "Currency" });
  ["USD", "EUR", "GBP", "CAD", "AUD", "JPY", "MXN", "NZD", "CHF", "SEK", "INR"].forEach((c) => {
    let sym = c;
    try { sym = new Intl.NumberFormat("en", { style: "currency", currency: c, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((x) => x.type === "currency").value; } catch (e) {}
    cur.append(el("option", { value: c, text: sym === c ? c : `${sym} ${c}` }));
  });
  const qty = stepper(it ? qtyOf(it) : 1, 99, "How many?");
  qty.input.id = "niQty";
  qty.el.classList.add("new-qty");
  const err = el("p", { class: "new-error", id: "niError", role: "alert", hidden: true });
  const save = el("button", { type: "submit", class: "btn-save", text: it ? "Save" : "Add to list" });
  const cancel = el("button", { type: "button", class: "text-link", text: "Cancel" });
  cancel.onclick = closeNewItem;

  if (signInUnder) { photoWrap.classList.add("with-link"); photoWrap.append(signInUnder); }
  const form = el("form", { class: "new-form", novalidate: true },
    el("span", { class: "sheet-grabber", "aria-hidden": "true" }),
    el("h2", { class: "add-title", id: "niTitle", text: it ? "Edit item" : "Add an item" }),
    // Nov 28 (Figma "Add from link"): Link first; pasting one fills in the rest (adding only).
    field("niLink", "Link (optional)", link, it ? null : el("p", { class: "new-hint", id: "niLinkHint", "aria-live": "polite", text: LINK_HINT })),
    photoWrap,
    field("niName", "Name", host(name)),
    field("niDesc", "Description (optional)", host(desc)),
    el("div", { class: "new-row" },
      el("div", { class: "new-field" }, el("label", { for: "niPrice", text: "Price (optional)" }), el("div", { class: "new-price" }, cur, host(price))),
      el("div", { class: "new-field qty-field" }, el("label", { for: "niQty", text: "How many?" }), qty.el)),
    err,
    el("div", { class: "form-actions" }, cancel, save));
  if (it) {
    name.value = it.name || "";
    link.value = shopLink(it);
    desc.value = it.description || "";
    if (it.price_label) price.value = it.price_label;
    else if (it.price != null && it.price !== "") { const n = Number(it.price); price.value = Number.isInteger(n) ? String(n) : n.toFixed(2); }
    const c = (it.currency || "USD").toUpperCase();
    if (![...cur.options].some((o) => o.value === c)) cur.append(el("option", { value: c, text: c }));
    cur.value = c;
  }
  if (!it) {
    link.addEventListener("paste", () => setTimeout(fillFromLink, 0));
    link.addEventListener("change", fillFromLink);
    // Typing in a field while it waits: it's yours now (no orbs, never overwritten).
    [name, desc, price].forEach((f) => f.addEventListener("input", () => { delete autoFilled[f.id]; stopOrbs(f.parentElement); }));
  }
  ["input", "focus", "blur"].forEach((ev) => desc.addEventListener(ev, () => markDescMore(desc)));
  form.onsubmit = (e) => { e.preventDefault(); if (editingItem) saveEditedItem(save, editingItem); else saveNewItem(save); };
  // Pinned Cancel / Add to list: a shadow + line on top only while more of the form is hidden under it (Nov 25).
  const markHidden = () => form.lastElementChild.classList.toggle("covering", form.scrollTop + form.clientHeight < form.scrollHeight - 2);
  form.addEventListener("scroll", markHidden, { passive: true });
  if (window.ResizeObserver) new ResizeObserver(markHidden).observe(form);
  // Return saves from any box (Shift+Return = new line in the description); Escape cancels.
  form.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter" && e.target.tagName === "TEXTAREA" && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
  });
  card.append(form);
  return card;
}

function closeNewItem() {
  teardownNewItem();
  const back = newItemBack && newItemBack.isConnected && newItemBack.offsetParent ? newItemBack : $("#listMenuBtn");
  if (back) back.focus();
}

function newItemError(msg, focusId) {
  const e = $("#niError");
  e.textContent = msg; e.hidden = !msg;
  if (focusId) $("#" + focusId).focus();
}

// Resize to ≤1600px on the long side, JPEG ~85%. Returns the upload blob + a data: preview (CSP allows data: images).
async function shrinkPhoto(file) {
  if (file.size > 25 * 1024 * 1024) throw new Error("too big");
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h); // transparent PNGs get a white background
  ctx.drawImage(bmp, 0, 0, w, h);
  const blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("encode"))), "image/jpeg", 0.85));
  return { blob, dataUrl: c.toDataURL("image/jpeg", 0.7) };
}

async function uploadPhoto(blob) {
  const tok = await NFAAuth.token(), uid = NFAAuth.userId();
  if (!tok || !uid) throw new Error("Sign in to add a photo.");
  const path = `${uid}/${crypto.randomUUID()}.jpg`;
  const res = await fetch(`${NFA_CONFIG.supabaseUrl}/storage/v1/object/${PHOTO_BUCKET}/${path}`, {
    method: "POST",
    headers: { apikey: NFA_CONFIG.supabaseKey, Authorization: `Bearer ${tok}`, "Content-Type": "image/jpeg", "x-upsert": "false", "cache-control": "31536000" },
    body: blob,
  });
  if (!res.ok) throw new Error(`upload ${res.status}`);
  return `${NFA_CONFIG.supabaseUrl}/storage/v1/object/public/${PHOTO_BUCKET}/${path}`;
}

let savingNew = false;
async function saveNewItem(btn) {
  if (savingNew) return;
  stopFill(false);
  newItemError("");
  const name = $("#niName").value.replace(/\s+/g, " ").trim().slice(0, 200);
  let url = $("#niLink").value.trim();
  const description = $("#niDesc").value.replace(/\s+/g, " ").trim().slice(0, 1000);
  const priceText = $("#niPrice").value.trim();
  if (!name) return newItemError("Add a name for this item.", "niName");
  if (url) {
    if (!/^https?:\/\//i.test(url)) url = "https://" + url;
    if (!isWebLink(url)) return newItemError("That link doesn't look right. Check it, or leave it empty.", "niLink");
    if (nfaIsAmazon(url)) return newItemError("NFA doesn't link to Amazon. Add a link to another shop, or leave it empty.", "niLink");
  }
  // Typed symbol/code wins ("€30"); a bare number uses the picker; anything else is kept as text ("priceless").
  const pp = nfaParsePrice(priceText, $("#niCurrency").value);
  savingNew = true;
  btn.disabled = true; btn.textContent = newItemPhoto ? "Uploading photo…" : "Adding…";
  try {
    const image = newItemPhoto ? await uploadPhoto(newItemPhoto) : (fetchedImage || null);
    const top = Math.min(0, ...items.map((i) => (typeof i.position === "number" ? i.position : Number(i.position) || 0)));
    const store = url ? new URL(url).hostname.replace(/^www\./, "") : null;
    const item = {
      id: crypto.randomUUID(), name, description: description || null, url: url || null, store,
      image, price: pp.price, saved_price: pp.price, currency: pp.price == null ? null : pp.currency, price_label: pp.label,
      position: top - 1, saved_at: new Date().toISOString(), amazon_blocked: false, owned: false,
      quantity: Math.min(99, Math.max(1, Math.round(Number($("#niQty").value)) || 1)),
    };
    const ok = await ownerRpc("owner_restore_item", { p_item: item });
    if (!ok) throw new Error("not saved");
    teardownNewItem();
    items.push(item);
    render(true);
    refocus(item);
    toast("Added to your list.");
  } catch (e) {
    btn.disabled = false; btn.textContent = "Add to list";
    newItemError(/upload/.test(e.message)
      ? "Couldn't upload the photo. Try again, or add the item without a photo."
      : "Couldn't add the item. Check your connection and try again.");
  } finally {
    savingNew = false;
  }
}

// ---------- Add item: fill in from a link (Nov 28; Figma "Add from link") ----------
// Pasting a link (or leaving the Link box after typing one) asks nfawishlist.com/api/preview (a Cloudflare
// function, site/functions/api/preview.js) to read the shop page. While it works, the photo and the empty
// fields show soft drifting grey orbs; "Stop" cancels, and it gives up after 8 s. Only empty fields are filled
// (or ones it filled before and nobody touched), and "Undo" clears what it filled. Amazon is refused here and
// on the server. The photo stays on the shop's server (like items saved with the extension).
const LINK_HINT = "Paste a link to fill in the photo, name and price.";
let linkFill = null;      // { ctrl, url } while asking
let lastFilledUrl = "";   // don't ask twice for the same link
let fetchedImage = null;  // shop photo URL, used when no photo was picked
let autoFilled = {};      // field id → value we put there

function linkHint(text, action, onAction) {
  const h = $("#niLinkHint");
  if (!h) return;
  h.textContent = text;
  if (action) {
    const b = el("button", { type: "button", class: "text-link inline", text: action });
    b.onclick = onAction;
    h.append(" ", b);
  }
}
function startOrbs(box) {
  if (!box || $(".orb-layer", box)) return;
  box.classList.add("waiting");
  const layer = el("span", { class: "orb-layer", "aria-hidden": "true" });
  const w = box.clientWidth || 300, h = box.clientHeight || 40, size = Math.max(h * 1.6, Math.min(w, 260) * 0.7);
  const rnd = (a, b) => a + Math.random() * (b - a);
  const px = () => `${Math.round(rnd(-0.25, 0.85) * w - size * 0.2)}px`, py = () => `${Math.round(rnd(-0.4, 0.9) * h - size * 0.2)}px`;
  for (let i = 0; i < 3; i++) {
    const o = el("span", { class: "orb" });
    o.style.width = o.style.height = `${Math.round(size)}px`;
    [["--x0", px()], ["--y0", py()], ["--x1", px()], ["--y1", py()], ["--x2", px()], ["--y2", py()],
      ["--d", `${rnd(2.8, 4.8).toFixed(1)}s`], ["--delay", `${(-rnd(0, 4)).toFixed(1)}s`]].forEach(([k, v]) => o.style.setProperty(k, v));
    layer.append(o);
  }
  box.append(layer);
}
function stopOrbs(box) {
  if (!box) return;
  box.classList.remove("waiting");
  const layer = $(".orb-layer", box);
  if (!layer) return;
  layer.classList.add("done");
  setTimeout(() => layer.remove(), 300);
}
const fillBoxes = () => [$(".new-media"), ...["niName", "niDesc", "niPrice"].map((id) => $("#" + id) && $("#" + id).parentElement)];
function stopFill(showHint) {
  const f = linkFill;
  linkFill = null;
  if (f) f.ctrl.abort();
  fillBoxes().forEach(stopOrbs);
  if (showHint) linkHint(LINK_HINT);
}
const freeToFill = (id) => { const v = $("#" + id).value.trim(); return !v || v === autoFilled[id]; };

async function fillFromLink() {
  if (editingItem || !$("#niLink")) return;
  let raw = $("#niLink").value.trim();
  if (!raw) { if (!linkFill) linkHint(LINK_HINT); return; }
  if (!/^https?:\/\//i.test(raw)) raw = "https://" + raw;
  let host = "";
  try { host = new URL(raw).hostname.replace(/^www\./, ""); } catch (e) {}
  if (!isWebLink(raw) || !/\.[a-z]{2,}$/i.test(host)) return;
  if (nfaIsAmazon(raw)) { stopFill(false); linkHint("NFA doesn't link to Amazon. Add a link to another shop."); return; }
  if ((linkFill && linkFill.url === raw) || raw === lastFilledUrl) return;
  stopFill(false);
  const fields = ["niName", "niDesc", "niPrice"].filter(freeToFill);
  const photo = !newItemPhoto;
  if (!fields.length && !photo) return;
  const ctrl = new AbortController();
  linkFill = { ctrl, url: raw };
  if (photo) startOrbs($(".new-media"));
  fields.forEach((id) => startOrbs($("#" + id).parentElement));
  linkHint("Getting the details…", "Stop", () => { stopFill(true); $("#niLink").focus(); });
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch("/api/preview", { method: "POST", headers: { "content-type": "application/json" }, signal: ctrl.signal,
      body: JSON.stringify({ url: raw, slug, token: editToken }) });
    const d = await res.json().catch(() => ({}));
    if (!linkFill || linkFill.ctrl !== ctrl) return; // stopped, or another link took over
    if (!res.ok) throw new Error(d.error || "unreadable");
    linkFill = null;
    lastFilledUrl = raw;
    applyFill(d, raw, host);
  } catch (e) {
    if (!linkFill || linkFill.ctrl !== ctrl) return;
    linkFill = null;
    fillBoxes().forEach(stopOrbs);
    linkHint(e.message === "no amazon" ? "NFA doesn't link to Amazon. Add a link to another shop." : "Couldn't read that page. Fill in the rest yourself.");
  } finally {
    clearTimeout(timer);
  }
}

function applyFill(d, raw, host) {
  const undo = { fields: {}, currency: $("#niCurrency").value, photo: false };
  const put = (id, value) => {
    const f = $("#" + id);
    if (value && freeToFill(id)) { undo.fields[id] = f.value; f.value = value; autoFilled[id] = value; }
    stopOrbs(f.parentElement);
  };
  put("niName", d.name);
  put("niDesc", d.description);
  markDescMore($("#niDesc"));
  let priceText = "";
  if (typeof d.price === "number" && Number.isFinite(d.price)) priceText = Number.isInteger(d.price) ? String(d.price) : d.price.toFixed(2);
  const priceWas = $("#niPrice").value;
  put("niPrice", priceText);
  if (priceText && $("#niPrice").value === priceText && priceWas !== priceText && /^[A-Z]{3}$/.test(d.currency || "")) {
    const cur = $("#niCurrency");
    if (![...cur.options].some((o) => o.value === d.currency)) cur.append(el("option", { value: d.currency, text: d.currency }));
    cur.value = d.currency;
  }
  const media = $(".new-media");
  if (!newItemPhoto && d.image && isWebLink(d.image) && !nfaIsAmazon(d.image)) {
    showFetchedPhoto(d.image, d.name);
    undo.photo = true;
  } else stopOrbs(media);
  const filled = Object.keys(undo.fields).length || undo.photo;
  if (!filled) { linkHint("Couldn't find the details on that page. Fill in the rest yourself."); return; }
  linkHint(`Filled in from ${host}.`, "Undo", () => {
    for (const [id, was] of Object.entries(undo.fields)) {
      const f = $("#" + id);
      if (f && f.value === autoFilled[id]) f.value = was;
      delete autoFilled[id];
    }
    $("#niCurrency").value = undo.currency;
    markDescMore($("#niDesc"));
    if (undo.photo && !newItemPhoto) clearFetchedPhoto();
    linkHint(LINK_HINT);
    $("#niLink").focus();
  });
}
// With a photo, "Change photo" is a text button under it (Sean, Nov 28: on top it covered the photo); without one,
// the dashed "Add photo" box fills the photo area. The file input moves with it (focus ring uses input + label).
// One-line description: show "…" when there's more than fits (textareas can't do text-overflow).
function markDescMore(d) {
  if (!d || !d.parentElement) return;
  requestAnimationFrame(() => {
    const closed = document.activeElement !== d;
    if (closed) d.scrollLeft = 0;
    d.parentElement.classList.toggle("desc-more", closed && (d.scrollWidth > d.clientWidth + 2 || d.scrollHeight > d.clientHeight + 2));
  });
}
function setPick(on) {
  const pick = $("#newItem label.new-photo"), file = $("#niPhoto"), media = $("#newItem .new-media");
  if (!pick || !media) return;
  pick.classList.toggle("has-photo", on);
  $(".new-photo-label", pick).textContent = on ? "Change photo" : "Add photo";
  const wrap = media.parentElement;
  if (on) wrap.append(file, pick); else media.append(file, pick);
  wrap.classList.toggle("side-pick", on);
}
function showFetchedPhoto(src, name) {
  const media = $(".new-media"), img = $(".img", media);
  fetchedImage = src;
  img.onload = () => { stopOrbs(media); img.classList.add("fade-in"); };
  img.onerror = () => { if (fetchedImage === src) clearFetchedPhoto(); };
  img.src = src; img.hidden = false; img.alt = name ? `Photo of ${name}` : "Photo from the shop";
  media.classList.add("has-fetched");
  setPick(true);
}
function clearFetchedPhoto() {
  const media = $(".new-media"), img = $(".img", media);
  fetchedImage = null;
  stopOrbs(media);
  if (!media) return;
  img.removeAttribute("src"); img.hidden = true; img.classList.remove("fade-in");
  media.classList.remove("has-fetched");
  setPick(false);
}

// Edit item (Nov 28): send only what changed; Undo puts the old values back.
async function saveEditedItem(btn, it) {
  if (savingNew) return;
  newItemError("");
  const name = $("#niName").value.replace(/\s+/g, " ").trim().slice(0, 200);
  let url = $("#niLink").value.trim();
  const description = $("#niDesc").value.replace(/\s+/g, " ").trim().slice(0, 1000);
  if (!name) return newItemError("Add a name for this item.", "niName");
  if (url) {
    if (!/^https?:\/\//i.test(url)) url = "https://" + url;
    if (!isWebLink(url)) return newItemError("That link doesn't look right. Check it, or leave it empty.", "niLink");
    if (nfaIsAmazon(url)) return newItemError("NFA doesn't link to Amazon. Add a link to another shop, or leave it empty.", "niLink");
  }
  const start = newItemStart.split("\u0001");
  const patch = {};
  if (name !== (it.name || "")) patch.name = name;
  if ((url || null) !== (shopLink(it) || null)) patch.url = url || null;
  if ((description || null) !== (it.description || null)) patch.description = description || null;
  if ($("#niPrice").value.trim() !== start[3] || $("#niCurrency").value !== start[4]) {
    const pp = nfaParsePrice($("#niPrice").value.trim(), $("#niCurrency").value);
    Object.assign(patch, { price: pp.price, currency: pp.price == null ? (it.currency || null) : pp.currency, price_label: pp.label });
  }
  const q = Math.min(99, Math.max(1, Math.round(Number($("#niQty").value)) || 1));
  if (q !== qtyOf(it)) patch.quantity = q;
  if (!newItemPhoto && !Object.keys(patch).length) { closeNewItem(); return; }
  savingNew = true;
  btn.disabled = true; btn.textContent = newItemPhoto ? "Uploading photo…" : "Saving…";
  try {
    if (newItemPhoto) patch.image = await uploadPhoto(newItemPhoto);
    const old = {};
    for (const k of Object.keys(patch)) old[k] = it[k] ?? null;
    if ("price" in patch) Object.assign(old, { price: it.price ?? null, currency: it.currency ?? null, price_label: it.price_label ?? null });
    const ok = await ownerRpc("owner_update_item", { p_item_id: it.id, p_patch: patch });
    if (!ok) throw new Error("not saved");
    const storeOf = (u) => (u ? new URL(u).hostname.replace(/^www\./, "") : null);
    const oldStore = it.store ?? null;
    Object.assign(it, patch);
    if ("url" in patch) it.store = storeOf(patch.url);
    teardownNewItem();
    render(true);
    refocus(it);
    toast("Saved.", async () => {
      Object.assign(it, old);
      if ("url" in old) it.store = oldStore;
      try { await ownerRpc("owner_update_item", { p_item_id: it.id, p_patch: old }); render(true); refocus(it); }
      catch (e) { toast("Couldn't undo. Try again."); }
    });
  } catch (e) {
    btn.disabled = false; btn.textContent = "Save";
    const m = String(e.message || "");
    newItemError(/no amazon/.test(m) ? "NFA doesn't link to Amazon. Add a link to another shop, or leave it empty."
      : /bad link/.test(m) ? "That link doesn't look right. Check it, or leave it empty."
      : /upload/.test(m) ? "Couldn't upload the photo. Try again, or save without changing it."
      : "Couldn't save. Check your connection and try again.");
  } finally {
    savingNew = false;
  }
}

// The photo box takes the photo's own shape, capped between 2:3 (tall) and 16:10 (wide), so photos
// fill it without bars; only extreme shapes get trimmed a little. Cards in a row may differ in height.
function fitPhoto(img) {
  const r = img.naturalWidth / img.naturalHeight;
  const box = img.closest(".media");
  if (!box || !r || !Number.isFinite(r)) return;
  box.style.aspectRatio = String(Math.min(1.6, Math.max(2 / 3, r)));
}

// ---------- Sign in with email (6-digit code, Nov 24; Figma "Other ways to sign in") ----------
// A dialog: email → code (paste works, signs in by itself at 6 digits). Cancel, Escape or a click
// outside closes it; reopening within 10 minutes goes back to the code step.
// via "site": this website signs in (NFAAuth). via "ext": the owner page asks the extension to do it,
// so the email joins the extension's list and share link (like "Sign in with Google" on the gate).
// ---------- Sign-in chooser (Dec 16; Figma "Sign in with Apple (Dec 16)", option C) ----------
// Every "Sign in" on the website opens this: Continue with Apple / Google / email. Apple first on
// iPhone, iPad and Mac, Google first elsewhere. before(): runs right before leaving (or after the email
// code works), e.g. to remember what to do after signing in. emailAfter: what happens after the email code.
// (The owner page's "Sign in to share" card stays Google + email: it signs in the extension, which has no Apple.)
let signinCtx = null;
function appleDevice() { return iosDevice() || /Macintosh/.test(navigator.userAgent); }
function openSignIn({ before = () => {}, emailAfter = () => location.reload() } = {}) {
  closeMenu();
  signinCtx = { before, emailAfter, back: document.activeElement };
  const box = $("#signinChoices");
  box.prepend(appleDevice() ? $("#signinApple") : $("#signinGoogle")); // the other one goes second
  if (appleDevice()) $("#signinApple").after($("#signinGoogle")); else $("#signinGoogle").after($("#signinApple"));
  const scrim = $("#signinScrim");
  scrim.hidden = false;
  requestAnimationFrame(() => scrim.classList.add("on"));
  $("#signinDialog").hidden = false;
  document.addEventListener("keydown", signinKeys, true);
  box.firstElementChild.focus();
}
function closeSignIn(refocus = true) {
  if (!signinCtx) return;
  const back = signinCtx.back;
  signinCtx = null;
  $("#signinDialog").hidden = true;
  $("#signinScrim").classList.remove("on");
  $("#signinScrim").hidden = true;
  document.removeEventListener("keydown", signinKeys, true);
  if (refocus && back && back.isConnected && back.offsetParent) back.focus();
}
function signinKeys(e) {
  if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); closeSignIn(); return; }
  if (e.key !== "Tab") return;
  const f = [...$("#signinDialog").querySelectorAll("button")].filter((x) => x.offsetParent);
  if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
  else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
}
function signInWith(provider) {
  if (!signinCtx) return;
  const { before } = signinCtx;
  closeSignIn(false);
  before();
  NFAAuth.signIn({ provider });
}
$("#signinGoogle").onclick = () => signInWith("google");
$("#signinApple").onclick = () => signInWith("apple");
$("#signinEmail").onclick = () => {
  if (!signinCtx) return;
  const { before, emailAfter, back } = signinCtx;
  closeSignIn(false);
  openEmail({ after: (status) => { before(); emailAfter(status); } });
  if (emailCtx) emailCtx.back = back; // closing the email dialog goes back to whatever opened the chooser
};
$("#signinCancel").onclick = () => closeSignIn();
$("#signinScrim").onclick = () => closeSignIn();
const EXT_EMAIL = "nfa-ext-email"; // sessionStorage {email, sentAt} while the extension's code is out
async function askExtension(msg) {
  const ids = NFA_CONFIG.extensionIds || [];
  const rt = window.chrome && chrome.runtime && chrome.runtime.sendMessage ? chrome.runtime : null;
  if (!rt || !ids.length) return null;
  let res = null;
  for (const id of ids) {
    res = await new Promise((resolve) => {
      try { rt.sendMessage(id, msg, (r) => { void chrome.runtime.lastError; resolve(r || null); }); }
      catch (e) { resolve(null); }
    });
    if (res && res.status !== "not-mine") break;
  }
  return res;
}
const emailVia = {
  site: {
    pending: () => NFAAuth.pendingEmail(),
    send: async (email) => NFAAuth.sendCode(email, await NFACaptcha.get()),
    verify: async (code) => { await NFAAuth.verifyCode(code); return "signed-in"; },
    cancel: () => NFAAuth.cancelEmail(),
  },
  ext: {
    pending() {
      try { const p = JSON.parse(sessionStorage.getItem(EXT_EMAIL) || "null"); return p && Date.now() - p.sentAt < 600000 ? p.email : ""; } catch (e) { return ""; }
    },
    async send(email) {
      // The extension can't run the bot check itself when its panel is closed, so the website passes one along.
      let r = await askExtension({ type: "nfa-email-send", slug, email, captcha: await NFACaptcha.get() });
      // A brand-new extension list first makes its account (that uses the token): one more try with a fresh one.
      if (r && r.status === "error" && /person/.test(r.message || "")) r = await askExtension({ type: "nfa-email-send", slug, email, captcha: await NFACaptcha.get() });
      if (!r || r.status === "not-mine") throw new Error("Open the NFA Wishlist extension and sign in there.");
      if (r.status === "error") throw new Error(r.message || "Couldn't send the code. Try again.");
      email = email.trim().toLowerCase();
      try { sessionStorage.setItem(EXT_EMAIL, JSON.stringify({ email, sentAt: Date.now() })); } catch (e) {}
      return email;
    },
    async verify(code) {
      const r = await askExtension({ type: "nfa-email-verify", slug, code });
      if (!r || r.status === "not-mine") throw new Error("Open the NFA Wishlist extension and sign in there.");
      if (r.status === "error") throw new Error(r.message || "That code didn't work. Check it, or send a new one.");
      try { sessionStorage.removeItem(EXT_EMAIL); } catch (e) {}
      return r.status;
    },
    cancel() { try { sessionStorage.removeItem(EXT_EMAIL); } catch (e) {} },
  },
};
let emailCtx = null, emailBusy = false, emailAddr = "";
function openEmail({ via = "site", after = () => location.reload() } = {}) {
  closeMenu();
  emailCtx = { api: emailVia[via], after, back: document.activeElement };
  const scrim = $("#emailScrim");
  scrim.hidden = false;
  requestAnimationFrame(() => scrim.classList.add("on"));
  $("#emailDialog").hidden = false;
  document.addEventListener("keydown", emailKeys, true);
  const pending = emailCtx.api.pending();
  if (pending) codeStep(pending);
  else if (via === "site" && extEmail) emailStep(extEmail, true);
  else emailStep("");
}
function closeEmail() {
  if (!emailCtx) return;
  const back = emailCtx.back;
  emailCtx = null;
  $("#emailDialog").hidden = true;
  $("#emailScrim").classList.remove("on");
  $("#emailScrim").hidden = true;
  document.removeEventListener("keydown", emailKeys, true);
  if (back && back.isConnected && back.offsetParent) back.focus();
}
function emailKeys(e) {
  if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); closeEmail(); return; }
  if (e.key !== "Tab") return;
  const f = [...$("#emailDialog").querySelectorAll("input, button")].filter((x) => !x.disabled && x.offsetParent);
  if (!f.length) return;
  if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
  else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
}
function emailError(msg, field) {
  $("#emailError").textContent = msg || "";
  $("#emailError").hidden = !msg;
  ["#emailInput", "#codeInput"].forEach((id) => $(id).removeAttribute("aria-invalid"));
  if (msg && field) $(field).setAttribute("aria-invalid", "true");
}
function emailStep(value, fromExt = false) {
  $("#emailTitle").textContent = "Sign in with email";
  $("#emailText").textContent = fromExt
    ? `You're signed in on the NFA extension as ${value}. We'll email you a 6-digit code to sign in here too.`
    : "We'll email you a 6-digit code. No password needed.";
  $("#emailStep").hidden = false; $("#codeStep").hidden = true; $("#codeLinks").hidden = true;
  $("#emailSubmit").textContent = "Email me a code";
  emailError("");
  $("#emailInput").value = value || "";
  (fromExt ? $("#emailSubmit") : $("#emailInput")).focus(); // prefilled: Return sends the code
}
function codeStep(email) {
  emailAddr = email;
  $("#emailTitle").textContent = "Check your email";
  $("#emailText").textContent = `We sent a 6-digit code to ${email}. It works for 10 minutes. Not there? Check your spam folder.`;
  $("#emailStep").hidden = true; $("#codeStep").hidden = false; $("#codeLinks").hidden = false;
  $("#emailSubmit").textContent = "Sign in";
  emailError("");
  $("#codeInput").value = "";
  $("#codeInput").focus();
}
function emailBusyOn(on) {
  emailBusy = on;
  $("#emailDialog").querySelectorAll("button, input").forEach((b) => { if (b.id !== "emailCancel") b.disabled = on; });
}
async function sendEmailCode(email) {
  if (!emailCtx) return false;
  emailBusyOn(true);
  try {
    const sent = await emailCtx.api.send(email);
    emailBusyOn(false);
    codeStep(sent || email);
    return true;
  } catch (e) {
    emailBusyOn(false);
    emailError(e.message || "Couldn't send the code. Try again.", $("#codeStep").hidden ? "#emailInput" : null);
    return false;
  }
}
async function checkEmailCode(code) {
  if (!emailCtx) return;
  emailBusyOn(true);
  let status;
  try {
    status = await emailCtx.api.verify(code);
  } catch (e) {
    emailBusyOn(false);
    emailError(e.message || "That code didn't work. Check it, or send a new one.", "#codeInput");
    $("#codeInput").focus(); $("#codeInput").select();
    return;
  }
  emailBusyOn(false);
  const after = emailCtx.after;
  closeEmail();
  after(status);
}
$("#emailForm").onsubmit = (e) => {
  e.preventDefault();
  if (emailBusy) return;
  if (!$("#emailStep").hidden) {
    const v = $("#emailInput").value.trim();
    if (v.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { emailError("Check the email address and try again.", "#emailInput"); $("#emailInput").focus(); return; }
    sendEmailCode(v);
  } else {
    const c = $("#codeInput").value.replace(/\D/g, "");
    if (c.length !== 6) { emailError("Type the 6-digit code from the email.", "#codeInput"); $("#codeInput").focus(); return; }
    checkEmailCode(c);
  }
};
$("#codeInput").oninput = () => {
  const el = $("#codeInput"), d = el.value.replace(/\D/g, "").slice(0, 6);
  if (el.value !== d) el.value = d;
  if (el.getAttribute("aria-invalid")) emailError("");
  if (d.length === 6 && !emailBusy) checkEmailCode(d);
};
$("#resendCode").onclick = async () => { if (!emailBusy && await sendEmailCode(emailAddr)) toast("New code sent."); };
$("#otherEmail").onclick = () => { if (emailCtx) emailCtx.api.cancel(); emailStep(emailAddr); };
$("#emailCancel").onclick = closeEmail;
$("#emailScrim").onclick = closeEmail;
