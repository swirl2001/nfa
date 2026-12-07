// Bot check page (Cloudflare Turnstile), shown in a small frame by nfawishlist.com and the NFA extension.
// The parent posts {type: "nfa-captcha-get", id}; this page answers {type: "nfa-captcha-token", id, token}.
// If Cloudflare wants a click, it says {type: "nfa-captcha-interactive"} so the parent can show the frame.
// Only our own site and extension builds may ask (NFA_CONFIG.extensionIds).
// Phone apps (Dec 6): the app opens this page in a hidden web view that has a "nfaCaptcha" handler
// (iPhone: window.webkit.messageHandlers.nfaCaptcha; Android: a JavaScript interface named nfaCaptcha).
// The page then asks for a token right away and sends the same messages to the app. One token per load.
(() => {
  const ios = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nfaCaptcha;
  const android = !ios && window.nfaCaptcha && typeof window.nfaCaptcha.postMessage === "function" ? window.nfaCaptcha : null;
  const toApp = (msg) => { try { if (ios) ios.postMessage(msg); else if (android) android.postMessage(JSON.stringify(msg)); } catch (e) {} };
  const allowed = new Set(["https://nfawishlist.com", "https://www.nfawishlist.com", location.origin,
    ...((NFA_CONFIG.extensionIds || []).map((id) => `chrome-extension://${id}`))]);
  let widget = null, ready = false, waiting = [], parentOrigin = null;
  const post = (msg) => { if (parentOrigin) window.parent.postMessage(msg, parentOrigin); toApp(msg); };
  if (ios || android) waiting.push("app");

  function run() {
    if (!ready || !waiting.length) return;
    const opts = {
      sitekey: NFA_CONFIG.turnstileSiteKey,
      appearance: "interaction-only", // invisible unless Cloudflare needs a click
      callback: (token) => { const w = waiting; waiting = []; w.forEach((id) => post({ type: "nfa-captcha-token", id, token })); },
      "error-callback": () => { const w = waiting; waiting = []; w.forEach((id) => post({ type: "nfa-captcha-error", id })); return true; },
      "expired-callback": () => { if (widget !== null) turnstile.reset(widget); },
      "before-interactive-callback": () => post({ type: "nfa-captcha-interactive" }),
      "after-interactive-callback": () => post({ type: "nfa-captcha-done" }),
    };
    if (widget === null) widget = turnstile.render("#widget", opts);
    else turnstile.reset(widget); // tokens are single-use: a fresh one for each request
  }
  window.nfaTurnstileReady = () => { ready = true; run(); };
  window.addEventListener("message", (e) => {
    if (!allowed.has(e.origin) || !e.data || e.data.type !== "nfa-captcha-get") return;
    parentOrigin = e.origin;
    waiting.push(String(e.data.id || ""));
    run();
  });
})();
