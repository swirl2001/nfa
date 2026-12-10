// nfawishlist.com/api/report — "Report a problem" (Dec 8 2026). Used by nfawishlist.com/report
// (footer on every page, list pages pass ?url=<the list>, the iPhone app's account menu opens it too).
// POST {reason, url, details, email, source, captcha} → saves a row in public.reports (migration 022) and
// emails Sean (ADMIN_EMAIL). Sean reviews in the Supabase dashboard; nothing is changed automatically.
// Secrets (Cloudflare Pages → Settings → Variables and secrets, set by Sean, shared with /api/shops):
// SUPABASE_SERVICE_KEY, RESEND_API_KEY, TURNSTILE_SECRET, ADMIN_EMAIL. Without them it answers
// "not set up yet" and the page offers an email to hello@nfawishlist.com instead.
// Nothing is logged. Rate limit: 5 reports per network address per hour (salted hash, kept with the row).
const SUPABASE_URL = "https://tpwsbimymlyjcotkvrqd.supabase.co";
const FROM = "NFA Wishlist <hello@nfawishlist.com>";
export const REASONS = {
  copyright: "Copyright concern",
  inappropriate: "Inappropriate image or text",
  harassment: "Harassment or abuse",
  illegal: "Illegal or dangerous item",
  privacy: "Privacy concern",
  other: "Something else",
  feedback: "Feedback", // Dec 10: nfawishlist.com/report?type=feedback (good news and ideas too; migration 024)
};

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
});
const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f<>]/g, " ").trim().slice(0, n);
const oneLine = (s, n) => clean(s, n).replace(/\s+/g, " ");
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
export const validEmail = (e) => /^[^\s@<>"]{1,64}@[a-z0-9.-]+\.[a-z]{2,}$/i.test(e) && e.length <= 254;

// The reported page: only http(s) links; a list code (?list=…) is pulled out so Sean can find the list.
export function reportedUrl(raw) {
  const s = oneLine(raw, 600);
  if (!s) return { url: null, slug: null };
  let u; try { u = new URL(s); } catch (e) { return { url: null, slug: null, bad: true }; }
  if (!/^https?:$/.test(u.protocol)) return { url: null, slug: null, bad: true };
  u.searchParams.delete("edit"); // never keep an owner's private edit code
  const slug = (u.searchParams.get("list") || "").slice(0, 64);
  return { url: u.toString(), slug: /^[A-Za-z0-9_-]+$/.test(slug) ? slug : null };
}

function db(env) {
  const headers = { apikey: env.SUPABASE_SERVICE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`, "content-type": "application/json" };
  const base = `${SUPABASE_URL}/rest/v1/reports`;
  return {
    async insert(row) { const r = await fetch(base, { method: "POST", headers: { ...headers, prefer: "return=representation" }, body: JSON.stringify(row) }); if (!r.ok) throw new Error(`db ${r.status}`); return (await r.json())[0]; },
    async recentFrom(ipHash) { const since = new Date(Date.now() - 3600e3).toISOString(); const r = await fetch(`${base}?ip_hash=eq.${ipHash}&created_at=gt.${since}&select=id`, { headers }); return r.ok ? (await r.json()).length : 0; },
  };
}

async function sendEmail(env, to, subject, text, replyTo) {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [to], subject, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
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

export async function handle(body, env, ip) {
  env = trimEnv(env);
  if (!env.SUPABASE_SERVICE_KEY || !env.RESEND_API_KEY || !env.TURNSTILE_SECRET || !env.ADMIN_EMAIL) return json({ error: "not set up yet" }, 503);
  const reason = String(body && body.reason || "");
  if (!REASONS[reason]) return json({ error: "reason" }, 400);
  const where = reportedUrl(body.url);
  if (where.bad) return json({ error: "url" }, 400);
  const details = clean(body.details, 2000);
  if ((reason === "other" || reason === "feedback") && !details) return json({ error: "details" }, 400);
  const email = oneLine(body.email, 254).toLowerCase();
  if (email && !validEmail(email)) return json({ error: "email" }, 400);
  const source = ["web", "ios", "extension"].includes(body.source) ? body.source : "web";

  const d = db(env);
  const ipHash = await sha256(`${env.IP_SALT || "nfa-report"}:${ip || ""}`);
  if ((await d.recentFrom(ipHash)) >= 5) return json({ error: "too many" }, 429);
  const check = await captchaOk(env, body.captcha, ip);
  if (check !== true) return json({ error: "captcha", why: check }, 400);

  const row = await d.insert({ reason, url: where.url, list_slug: where.slug, details: details || null, reporter_email: email || null, source, ip_hash: ipHash });
  await sendEmail(env, env.ADMIN_EMAIL, `${reason === "feedback" ? "Feedback" : `Report: ${REASONS[reason]}`}${where.slug ? ` (list ${where.slug})` : ""}`, [
    `${REASONS[reason]}`,
    `Page: ${where.url || "(none given)"}`,
    `Details: ${details || "(none)"}`,
    `Reporter: ${email || "(no email)"} · from ${source}`,
    `Report ${row.id}. Review it in Supabase → Table editor → reports (set status and notes there).`,
  ].join("\n\n"), email || undefined).catch(() => {}); // the report is saved even if the email fails
  return json({ ok: true });
}

export async function onRequest(ctx) {
  if (ctx.request.method !== "POST") return json({ error: "method" }, 405);
  const origin = ctx.request.headers.get("origin") || "";
  if (origin && origin !== new URL(ctx.request.url).origin) return json({ error: "origin" }, 403);
  let body; try { body = await ctx.request.json(); } catch (e) { return json({ error: "body" }, 400); }
  try { return await handle(body, ctx.env || {}, ctx.request.headers.get("cf-connecting-ip")); }
  catch (e) { return json({ error: "server" }, 502); }
}
