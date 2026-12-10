// For shops (Dec 4 2026; Figma "Shops: join / remove"). Builds the page from the address:
//   /shops            join the Local gift guide (form)        /shops?remove   remove your shop (form)
//   /shops?confirm=…  the shop's email link: one button       /shops?review=… Sean's email link: Approve / Decline
// Talks only to /api/shops. DOM built with textContent (never innerHTML). Save/Cancel standard; fields 8px rounded.
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const q = new URLSearchParams(location.search);
  const main = $("#shops");
  function el(tag, props = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") n.className = v; else if (k === "text") n.textContent = v;
      else if (typeof v === "boolean") { if (v) n.setAttribute(k, ""); } else n.setAttribute(k, v);
    }
    kids.forEach((c) => c && n.append(c));
    return n;
  }
  async function api(body) {
    const r = await fetch("api/shops", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    return { status: r.status, ...d };
  }
  const page = (title, lead, ...kids) => { main.textContent = ""; main.append(...[el("h1", { class: "shops-title", text: title }), lead ? el("p", { class: "shops-lead", text: lead }) : null, ...kids].filter(Boolean)); };
  const card = (...kids) => el("section", { class: "shops-card" }, ...kids);
  const actions = (...kids) => el("div", { class: "form-actions shops-actions" }, ...kids);
  const errorLine = () => el("p", { class: "shops-error", role: "alert", hidden: true });
  const showError = (box, msg, focusId) => { box.textContent = msg; box.hidden = !msg; if (focusId) $("#" + focusId).focus(); };
  function field(id, label, opts = {}) {
    const input = el("input", { id, type: opts.type || "text", autocomplete: opts.autocomplete || "off", maxlength: String(opts.max || 200), placeholder: opts.placeholder || "", inputmode: opts.inputmode || "" });
    if (!opts.inputmode) input.removeAttribute("inputmode");
    const wrap = el("div", { class: "shops-field" + (opts.short ? " short" : "") }, el("label", { for: id, text: label }), input);
    if (opts.hint) { const h = el("p", { class: "shops-hint", id: id + "Hint", text: opts.hint }); input.setAttribute("aria-describedby", h.id); wrap.append(h); }
    return wrap;
  }
  function check(id, label, sub, checked = false) {
    const box = el("input", { id, type: "checkbox", checked });
    return el("div", { class: "shops-check" }, box, el("label", { for: id }, el("span", { text: label }), sub ? el("span", { class: "shops-hint", text: sub }) : null));
  }
  const ERRORS = {
    shopName: ["Add your shop's name.", "sName"], website: ["Check the website address, like yourshop.com.", "sSite"], email: ["Check the email address.", "sEmail"],
    zip: ["Add your shop's 5-digit ZIP code, or tick Online only.", "sZip"], consent: ["Tick the last box so we can show your products.", "sConsent"],
    captcha: ["Couldn't confirm you're a person. Try again."], "too many": ["Too many requests for now. Try again in an hour."],
    "not set up yet": ["Sign-ups open soon. Email hello@nfawishlist.com in the meantime."],
  };
  const friendly = (r) => (ERRORS[r.error] || ["Something went wrong. Check your connection and try again."]);

  function joinForm() {
    const err = errorLine();
    const send = el("button", { type: "submit", class: "btn-save", text: "Join the guide" });
    const form = el("form", { class: "shops-form", novalidate: true },
      field("sName", "Shop name", { autocomplete: "organization", max: 120 }),
      field("sSite", "Shop website", { autocomplete: "url", placeholder: "yourshop.com", max: 300 }),
      field("sEmail", "Email", { type: "email", autocomplete: "email", max: 254, placeholder: "hello@yourshop.com", hint: "Use an email at your shop's website so we can confirm it's you. A Gmail or other address works too; we'll check it by hand." }),
      field("sZip", "ZIP code of your shop", { inputmode: "numeric", max: 5, short: true, autocomplete: "postal-code" }),
      check("sOnline", "Online only: no shop people can visit"),
      check("sShips", "We ship anywhere in the US", "Your products also show for people who choose Anywhere."),
      check("sConsent", "NFA can show my products and photos in the guide and link to my shop.", "Free. You can remove your shop any time."),
      err,
      actions(el("a", { class: "text-link", href: "./?guide", text: "Cancel" }), send));
    const zip = $("#sZip", form);
    zip.addEventListener("input", () => { zip.value = zip.value.replace(/\D/g, "").slice(0, 5); });
    $("#sOnline", form).addEventListener("change", (e) => { zip.disabled = e.target.checked; if (e.target.checked) zip.value = ""; });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      showError(err, "");
      const body = { action: "join", shopName: $("#sName", form).value, website: $("#sSite", form).value, email: $("#sEmail", form).value.trim(),
        zip: zip.value, onlineOnly: $("#sOnline", form).checked, shipsUs: $("#sShips", form).checked, consent: $("#sConsent", form).checked };
      if (!body.shopName.trim()) return showError(err, ERRORS.shopName[0], "sName");
      if (!body.website.trim()) return showError(err, ERRORS.website[0], "sSite");
      if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(body.email)) return showError(err, ERRORS.email[0], "sEmail");
      if (!body.onlineOnly && !/^\d{5}$/.test(body.zip)) return showError(err, ERRORS.zip[0], "sZip");
      if (!body.consent) return showError(err, ERRORS.consent[0], "sConsent");
      send.disabled = true; send.textContent = "Sending…";
      try { body.captcha = typeof NFACaptcha !== "undefined" ? await NFACaptcha.get() : null; } catch (x) { body.captcha = null; }
      const r = await api(body).catch(() => ({ status: 0 }));
      send.disabled = false; send.textContent = "Join the guide";
      if (r.ok) return sent(body.email, r.emailMatchesSite, "join");
      const [msg, id] = friendly(r); showError(err, msg, id);
    });
    page("Add your shop to the Local gift guide",
      "Free for independent shops. People near you, and anywhere if you ship, can find your products and add them to their wishlists. We read your products from your own website (Shopify, Squarespace, Wix, Square Online or WooCommerce), so there's nothing to type in.",
      card(form), el("p", { class: "shops-other" }, el("a", { class: "text-link inline", href: "shops?remove", text: "Already in the guide? Remove your shop" })));
    $("#sName").focus();
  }

  function removeForm() {
    const err = errorLine();
    const send = el("button", { type: "submit", class: "btn-save", text: "Remove my shop" });
    const form = el("form", { class: "shops-form", novalidate: true },
      field("sSite", "Shop website", { autocomplete: "url", placeholder: "yourshop.com", max: 300 }),
      field("sEmail", "Email", { type: "email", autocomplete: "email", max: 254, placeholder: "hello@yourshop.com", hint: "An email at your shop's website. We'll send a link to confirm." }),
      err, actions(el("a", { class: "text-link", href: "shops", text: "Cancel" }), send));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      showError(err, "");
      const body = { action: "remove", website: $("#sSite", form).value, email: $("#sEmail", form).value.trim() };
      if (!body.website.trim()) return showError(err, ERRORS.website[0], "sSite");
      if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(body.email)) return showError(err, ERRORS.email[0], "sEmail");
      send.disabled = true; send.textContent = "Sending…";
      try { body.captcha = typeof NFACaptcha !== "undefined" ? await NFACaptcha.get() : null; } catch (x) { body.captcha = null; }
      const r = await api(body).catch(() => ({ status: 0 }));
      send.disabled = false; send.textContent = "Remove my shop";
      if (r.ok) return sent(body.email, r.emailMatchesSite, "remove");
      const [msg, id] = friendly(r); showError(err, msg, id);
    });
    page("Remove your shop from the guide", "Your products leave the Local gift guide within a day. Items people already saved to their own wishlists stay there.", card(form));
    $("#sSite").focus();
  }

  function sent(email, matches, kind) {
    const again = el("a", { class: "text-link", href: kind === "join" ? "shops" : "shops?remove", text: "Use a different email" });
    const next = kind === "join"
      ? `Click it to confirm it's your shop. After that we take a quick look, and your products show in the guide, usually within a day. We'll email you when they do.`
      : `Click it to confirm, and your shop leaves the guide within a day.`;
    page(kind === "join" ? "Add your shop to the Local gift guide" : "Remove your shop from the guide", "",
      card(el("h2", { class: "shops-card-title", text: "Check your email" }),
        el("p", { class: "shops-text", text: `We sent a link to ${email}. ${next}${matches ? "" : " Because the email isn't at your shop's website, we'll also check it by hand."}` }),
        actions(again)));
    $(".shops-card-title").setAttribute("tabindex", "-1"); $(".shops-card-title").focus();
  }

  function linkPage(kind) {
    const ref = q.get(kind);
    const err = errorLine();
    const result = el("p", { class: "shops-text", role: "status" });
    const done = (msg) => { result.textContent = msg; c.querySelectorAll("button").forEach((b) => b.remove()); };
    const say = (r) => {
      if (r.error === "expired") return showError(err, "This link is more than a week old. Fill in the form again.");
      if (!r.ok) { const [msg] = friendly(r.error === "link" ? { error: "x" } : r); return showError(err, r.error === "link" ? "This link doesn't work. Copy the whole link from the email, or fill in the form again." : msg); }
      const s = r.status;
      done(s === "pending_review" ? "Thanks! Your shop is confirmed. We'll take a quick look and email you when your products are in the guide."
        : s === "removed" ? "Done: your shop leaves the guide within a day."
        : s === "approved" ? `Approved${r.shop ? `: ${r.shop}` : ""}. They've been emailed.`
        : s === "declined" ? `Declined${r.shop ? `: ${r.shop}` : ""}.` : "Done.");
    };
    let c;
    if (kind === "confirm") {
      const b = el("button", { type: "button", class: "btn-save", text: "Confirm" });
      b.onclick = async () => { b.disabled = true; say(await api({ action: "confirm", ref }).catch(() => ({ status: 0 }))); b.disabled = false; };
      c = card(el("h2", { class: "shops-card-title", text: "Confirm it's your shop" }), el("p", { class: "shops-text", text: "Press Confirm to finish. (Nothing happens until you do.)" }), result, err, actions(b));
      page("NFA Wishlist for shops", "", c);
    } else {
      const yes = el("button", { type: "button", class: "btn-save", text: "Approve" });
      const no = el("button", { type: "button", class: "text-link", text: "Decline" });
      const go = async (decision) => { yes.disabled = no.disabled = true; say(await api({ action: "review", ref, decision }).catch(() => ({ status: 0 }))); yes.disabled = no.disabled = false; };
      yes.onclick = () => go("approve"); no.onclick = () => go("decline");
      c = card(el("h2", { class: "shops-card-title", text: "Review this shop" }), el("p", { class: "shops-text", text: "The details are in the email. Approve to add it to the guide (the shop is emailed), or decline." }), result, err, actions(no, yes));
      page("NFA Wishlist for shops", "", c);
    }
  }

  if (q.has("confirm")) linkPage("confirm");
  else if (q.has("review")) linkPage("review");
  else if (q.has("remove")) removeForm();
  else joinForm();
})();
