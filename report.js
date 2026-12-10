// Report a problem (Dec 8 2026). Builds the form on report.html and posts to /api/report.
// ?url=<page> pre-fills "Link" (list pages pass their friends link); ?from=ios|extension marks where it came from.
// If the server isn't set up yet (or fails), offers an email to hello@nfawishlist.com with the report filled in.
// DOM built with textContent (never innerHTML). Save/Cancel standard; fields 8px rounded.
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const q = new URLSearchParams(location.search);
  const main = $("#report");
  const REASONS = [
    ["copyright", "Copyright concern", "A photo or text that belongs to someone else"],
    ["inappropriate", "Inappropriate image or text", "Sexual, violent or hateful content"],
    ["harassment", "Harassment or abuse", "A list or item aimed at hurting someone"],
    ["illegal", "Illegal or dangerous item", ""],
    ["privacy", "Privacy concern", "Someone's personal details or photos shared without permission"],
    ["other", "Something else", ""],
  ];
  function el(tag, props = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") n.className = v; else if (k === "text") n.textContent = v;
      else if (typeof v === "boolean") { if (v) n.setAttribute(k, ""); } else n.setAttribute(k, v);
    }
    kids.forEach((c) => c && n.append(c));
    return n;
  }
  const source = ["ios", "extension"].includes(q.get("from")) ? q.get("from") : "web";
  function startUrl() {
    const raw = q.get("url") || "";
    try { const u = new URL(raw); if (!/^https?:$/.test(u.protocol)) return ""; u.searchParams.delete("edit"); return u.toString(); } catch (e) { return ""; }
  }

  const err = el("p", { class: "report-error", role: "alert", hidden: true });
  const showError = (msg, focus) => { err.textContent = msg; err.hidden = !msg; if (focus) focus.focus(); };

  const radios = el("div", { class: "report-reasons", role: "radiogroup", "aria-labelledby": "rReasonLabel" },
    ...REASONS.map(([value, label, sub]) => el("label", { class: "report-reason" },
      el("input", { type: "radio", name: "reason", value }),
      el("span", { class: "report-reason-text" }, el("span", { text: label }), sub ? el("span", { class: "report-hint", text: sub }) : null))));
  const url = el("input", { id: "rUrl", type: "url", inputmode: "url", autocomplete: "off", maxlength: "600", placeholder: "https://nfawishlist.com/?list=…", value: startUrl() });
  const details = el("textarea", { id: "rDetails", rows: "4", maxlength: "2000", placeholder: "Which item, and what's wrong?" });
  const email = el("input", { id: "rEmail", type: "email", autocomplete: "email", maxlength: "254", placeholder: "you@example.com" });
  const send = el("button", { type: "submit", class: "btn-save", text: "Send report" });
  const cancel = el("a", { class: "text-link", href: "./", text: "Cancel" });
  cancel.addEventListener("click", (e) => { if (history.length > 1) { e.preventDefault(); history.back(); } });

  const form = el("form", { class: "report-form", novalidate: true },
    el("fieldset", { class: "report-field" }, el("legend", { id: "rReasonLabel", text: "What's wrong?" }), radios),
    el("div", { class: "report-field" }, el("label", { for: "rUrl", text: "Link (optional)" }), url,
      el("p", { class: "report-hint", text: "The wishlist or item page. If you came from a wishlist, it's filled in." })),
    el("div", { class: "report-field" }, el("label", { for: "rDetails", text: "Details (optional)" }), details),
    el("div", { class: "report-field" }, el("label", { for: "rEmail", text: "Your email (optional)" }), email,
      el("p", { class: "report-hint", text: "Only if you'd like a reply. We never share it." })),
    err,
    el("p", { class: "report-hint", text: "" }, "Copyright owners: see ", el("a", { class: "text-link inline", href: "copyright", text: "how to send a copyright notice" }), "."),
    el("div", { class: "form-actions report-actions" }, cancel, send));
  main.append(el("section", { class: "report-card" }, form));

  const chosen = () => { const r = form.querySelector("input[name=reason]:checked"); return r ? r.value : ""; };
  function mailto(body) {
    const label = (REASONS.find((r) => r[0] === body.reason) || [, "Report"])[1];
    const text = [`Reason: ${label}`, `Link: ${body.url || "(none)"}`, `Details: ${body.details || "(none)"}`].join("\n\n");
    return `mailto:hello@nfawishlist.com?subject=${encodeURIComponent("Report: " + label)}&body=${encodeURIComponent(text)}`;
  }
  function done(title, text, extra) {
    main.textContent = "";
    const h = el("h1", { class: "report-title", tabindex: "-1", text: title });
    main.append(h, el("p", { class: "report-lead", text }), extra || el("p", { class: "report-lead" }, el("a", { class: "text-link inline", href: "./", text: "Back to NFA Wishlist" })));
    h.focus();
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    showError("");
    const body = { reason: chosen(), url: url.value.trim(), details: details.value.trim(), email: email.value.trim(), source };
    if (!body.reason) return showError("Choose what's wrong.", radios.querySelector("input"));
    if (body.url && !/^https?:\/\/\S+$/i.test(body.url)) return showError("Check the link. It should start with https://", url);
    if (body.reason === "other" && !body.details) return showError("Tell us a little about the problem.", details);
    if (body.email && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(body.email)) return showError("Check your email address, or leave it empty.", email);
    send.disabled = true; send.textContent = "Sending…";
    try { body.captcha = typeof NFACaptcha !== "undefined" ? await NFACaptcha.get() : null; } catch (x) { body.captcha = null; }
    let r = { status: 0 };
    try { const res = await fetch("api/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); r = { status: res.status, ...(await res.json().catch(() => ({}))) }; } catch (x) { /* offline */ }
    send.disabled = false; send.textContent = "Send report";
    if (r.ok) return done("Thanks for telling us", "We'll review this report and take action if it breaks our rules.");
    if (r.error === "too many") return showError("Too many reports from here for now. Try again in an hour, or email hello@nfawishlist.com.");
    if (r.error === "captcha") return showError(`Couldn't confirm you're a person. Try again.${r.why ? ` (${r.why})` : ""}`);
    // Not set up yet, server trouble or offline: hand it to their email app, already filled in.
    const a = el("a", { class: "btn-save", href: mailto(body), text: "Email the report" });
    done("Send it by email", "Our report form isn't working right now. Email it to hello@nfawishlist.com instead; we've filled it in for you.",
      el("div", { class: "report-actions-row" }, a));
  });
})();
