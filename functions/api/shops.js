// nfawishlist.com/api/shops — shops join or leave the Local gift guide (Dec 4 2026; Figma "Shops: join / remove").
// POST {action:"join"|"remove", shopName, website, email, zip, onlineOnly, shipsUs, consent, captcha}
//   → saves the request (table shop_signups, migration 020) and emails the shop a confirmation link.
// POST {action:"confirm", ref} (from the shop's link, via the /shops page button) → join: waits for Sean's review
//   and emails Sean Approve / Decline links; remove with an email at the shop's domain: removed right away.
// POST {action:"review", ref, decision:"approve"|"decline"} (Sean's link, via the /shops page) → approve / decline;
//   the shop gets an email when approved.
// Links in emails never act by themselves (email scanners open links): they open /shops, and a button does it.
// Secrets (Cloudflare Pages → Settings → Variables and secrets, set by Sean): SUPABASE_SERVICE_KEY, RESEND_API_KEY,
// TURNSTILE_SECRET, ADMIN_EMAIL. Without them the function answers "not set up yet" and saves nothing.
// A link clicked twice just reports where things stand (its hash is kept; the status decides). Nothing is logged. Rate limit: 5 requests per network address per hour (salted hash, wiped with the row).
const SUPABASE_URL = "https://tpwsbimymlyjcotkvrqd.supabase.co";
const SITE = "https://nfawishlist.com";
const FROM = "NFA Wishlist <hello@nfawishlist.com>";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
});
const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(24)));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The shop's website → {url, host} (http(s) only, real hostnames, no Amazon).
export function siteOf(raw) {
  let s = clean(raw, 300);
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = "https://" + s;
  let u; try { u = new URL(s); } catch (e) { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (!/^https?:$/.test(u.protocol) || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) || /(^|\.)(amazon|amzn)\./.test(host)) return null;
  return { url: `https://${u.hostname.toLowerCase()}/`, host };
}
export const validEmail = (e) => /^[^\s@<>"]{1,64}@[a-z0-9.-]+\.[a-z]{2,}$/i.test(e) && e.length <= 254;
// hello@missionminis.com ↔ missionminis.com (or shop.missionminis.com / mail.missionminis.com)
export function emailMatchesSite(email, host) {
  const d = String(email).split("@")[1].toLowerCase();
  return d === host || d.endsWith("." + host) || host.endsWith("." + d);
}

function db(env) {
  const headers = { apikey: env.SUPABASE_SERVICE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`, "content-type": "application/json" };
  const base = `${SUPABASE_URL}/rest/v1/shop_signups`;
  return {
    async insert(row) { const r = await fetch(base, { method: "POST", headers: { ...headers, prefer: "return=representation" }, body: JSON.stringify(row) }); if (!r.ok) throw new Error(`db ${r.status}`); return (await r.json())[0]; },
    async get(id) { const r = await fetch(`${base}?id=eq.${id}&select=*`, { headers }); if (!r.ok) throw new Error(`db ${r.status}`); return (await r.json())[0] || null; },
    async update(filter, patch) { const r = await fetch(`${base}?${filter}`, { method: "PATCH", headers, body: JSON.stringify(patch) }); if (!r.ok) throw new Error(`db ${r.status}`); },
    async recentFrom(ipHash) { const since = new Date(Date.now() - 3600e3).toISOString(); const r = await fetch(`${base}?ip_hash=eq.${ipHash}&created_at=gt.${since}&select=id`, { headers }); return r.ok ? (await r.json()).length : 0; },
  };
}

async function sendEmail(env, to, subject, lines) {
  const text = lines.join("\n\n");
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [to], subject, text }),
  });
  if (!r.ok) throw new Error(`email ${r.status}`);
}

async function captchaOk(env, token, ip) {
  if (!token) return "no token";
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST", body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, remoteip: ip || "" }),
  }).catch(() => null);
  if (!r) return "no answer";
  const out = await r.json().catch(() => ({}));
  return out.success ? true : (out["error-codes"] || []).join(",") || `http ${r.status}`; // Cloudflare's reason (no secrets in it)
}
// Secrets pasted into Cloudflare's box can carry a stray space or newline (Dec 10: the bot check kept failing).
const trimEnv = (env) => Object.fromEntries(Object.entries(env || {}).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));

const parseRef = (ref) => { const [id, token] = String(ref || "").split("."); return UUID.test(id || "") && /^[0-9a-f]{48}$/.test(token || "") ? { id, token } : null; };

export async function handle(body, env, ip) {
  env = trimEnv(env);
  if (!env.SUPABASE_SERVICE_KEY || !env.RESEND_API_KEY || !env.TURNSTILE_SECRET || !env.ADMIN_EMAIL) return json({ error: "not set up yet" }, 503);
  const d = db(env);
  const action = body && body.action;

  if (action === "join" || action === "remove") {
    const site = siteOf(body.website);
    const email = clean(body.email, 254).toLowerCase();
    const shopName = clean(body.shopName, 120);
    if (!site) return json({ error: "website" }, 400);
    if (!validEmail(email)) return json({ error: "email" }, 400);
    if (action === "join") {
      if (!shopName) return json({ error: "shopName" }, 400);
      if (body.consent !== true) return json({ error: "consent" }, 400);
      if (!body.onlineOnly && !/^\d{5}$/.test(String(body.zip || ""))) return json({ error: "zip" }, 400);
    }
    const ipHash = await sha256(`${env.IP_SALT || "nfa-shops"}:${ip || ""}`);
    if ((await d.recentFrom(ipHash)) >= 5) return json({ error: "too many" }, 429);
    if ((await captchaOk(env, body.captcha, ip)) !== true) return json({ error: "captcha" }, 400);
    const token = randomToken();
    const row = await d.insert({
      kind: action, shop_name: shopName || null, website: site.url, host: site.host, email,
      email_matches_site: emailMatchesSite(email, site.host), zip: action === "join" && /^\d{5}$/.test(String(body.zip || "")) ? String(body.zip) : null,
      online_only: !!body.onlineOnly, ships_us: !!body.shipsUs, consent: action === "join" && body.consent === true,
      status: "pending_email", confirm_hash: await sha256(token), ip_hash: ipHash,
    });
    const link = `${SITE}/shops?confirm=${row.id}.${token}`;
    await sendEmail(env, email, action === "join" ? "Confirm your shop for the NFA Local gift guide" : "Confirm removing your shop from the NFA Local gift guide", [
      action === "join"
        ? `Hi! Someone (hopefully you) asked to add ${shopName} (${site.host}) to the NFA Wishlist Local gift guide.`
        : `Hi! Someone (hopefully you) asked to remove ${site.host} from the NFA Wishlist Local gift guide.`,
      `To confirm, open this link and press the button:\n${link}`,
      "If this wasn't you, ignore this email. Nothing happens without the button.",
      "— NFA Wishlist · nfawishlist.com",
    ]);
    return json({ ok: true, emailMatchesSite: row.email_matches_site });
  }

  if (action === "confirm") {
    const ref = parseRef(body.ref);
    if (!ref) return json({ error: "link" }, 400);
    const row = await d.get(ref.id);
    if (!row || row.confirm_hash !== (await sha256(ref.token))) return json({ error: "link" }, 400);
    if (row.status !== "pending_email") return json({ ok: true, status: row.status, kind: row.kind });
    if (Date.now() - Date.parse(row.created_at) > 7 * 86400e3) { await d.update(`id=eq.${row.id}`, { status: "expired" }); return json({ error: "expired" }, 410); }
    if (row.kind === "remove" && row.email_matches_site) {
      await d.update(`host=eq.${encodeURIComponent(row.host)}&status=in.(pending_review,approved)`, { status: "removed", decided_at: new Date().toISOString() });
      await d.update(`id=eq.${row.id}`, { status: "removed", confirmed_at: new Date().toISOString(), decided_at: new Date().toISOString() });
      return json({ ok: true, status: "removed", kind: "remove" });
    }
    const review = randomToken();
    await d.update(`id=eq.${row.id}`, { status: "pending_review", confirmed_at: new Date().toISOString(), review_hash: await sha256(review) });
    const base = `${SITE}/shops?review=${row.id}.${review}`;
    await sendEmail(env, env.ADMIN_EMAIL, `${row.kind === "join" ? "New shop" : "Remove request"}: ${row.shop_name || row.host}`, [
      row.kind === "join" ? `${row.shop_name} wants to join the Local gift guide.` : `${row.host} asks to be removed (email isn't at the shop's domain, so it needs your OK).`,
      `Website: ${row.website}\nEmail: ${row.email} (${row.email_matches_site ? "at the shop's own domain" : "NOT at the shop's domain: check it's really them"})\nZIP: ${row.zip || "online only"}\nShips anywhere in the US: ${row.ships_us ? "yes" : "no"}`,
      `Approve or decline:\n${base}`,
    ]);
    return json({ ok: true, status: "pending_review", kind: row.kind });
  }

  if (action === "review") {
    const ref = parseRef(body.ref);
    const decision = body.decision;
    if (!ref || !["approve", "decline"].includes(decision)) return json({ error: "link" }, 400);
    const row = await d.get(ref.id);
    if (!row || row.review_hash !== (await sha256(ref.token))) return json({ error: "link" }, 400);
    if (row.status !== "pending_review") return json({ ok: true, status: row.status, kind: row.kind, shop: row.shop_name || row.host });
    const now = new Date().toISOString();
    if (row.kind === "remove") {
      if (decision === "approve") await d.update(`host=eq.${encodeURIComponent(row.host)}&status=in.(pending_review,approved)`, { status: "removed", decided_at: now });
      await d.update(`id=eq.${row.id}`, { status: decision === "approve" ? "removed" : "declined", decided_at: now });
      return json({ ok: true, status: decision === "approve" ? "removed" : "declined", kind: "remove", shop: row.host });
    }
    await d.update(`id=eq.${row.id}`, { status: decision === "approve" ? "approved" : "declined", decided_at: now });
    if (decision === "approve") {
      await sendEmail(env, row.email, "You're in the NFA Local gift guide", [
        `Good news: ${row.shop_name} is joining the NFA Wishlist Local gift guide. Your products will show within a few days, after our next update.`,
        `People can add them to their wishlists and buy from your own website. To leave the guide any time: ${SITE}/shops?remove`,
        "— NFA Wishlist · nfawishlist.com",
      ]);
    }
    return json({ ok: true, status: decision === "approve" ? "approved" : "declined", kind: "join", shop: row.shop_name });
  }
  return json({ error: "action" }, 400);
}

export async function onRequest(ctx) {
  if (ctx.request.method !== "POST") return json({ error: "method" }, 405);
  const origin = ctx.request.headers.get("origin") || "";
  if (origin && origin !== new URL(ctx.request.url).origin) return json({ error: "origin" }, 403);
  let body; try { body = await ctx.request.json(); } catch (e) { return json({ error: "body" }, 400); }
  try { return await handle(body, ctx.env || {}, ctx.request.headers.get("cf-connecting-ip")); }
  catch (e) { return json({ error: "server" }, 502); }
}
