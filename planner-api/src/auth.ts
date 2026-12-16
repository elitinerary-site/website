// Members-only sign-in for the planner.
//
// Who counts as a member comes from the "Elitinerary – Applications" Google Sheet, through a small
// Apps Script web app (see apps-script/planner-members.gs). A member signs in with their email and a
// 6-digit code that the Apps Script emails from members@elitinerary.com. The Worker then hands out a
// signed session token, and re-checks membership on every plan, so removing someone takes effect
// within a few minutes.

export interface AuthEnv {
  KV: KVNamespace;
  SESSION_SECRET?: string; // optional; derived from MEMBERS_KEY when not set
  MEMBERS_URL: string; // Apps Script web app /exec URL
  MEMBERS_KEY: string; // shared secret, same as the Apps Script property PLANNER_KEY
  BREVO_API_KEY?: string; // optional; when set, codes are emailed through Brevo (Apps Script is the fallback)
  MAIL_FROM?: string; // sender for Brevo, default members@elitinerary.com
  FETCH?: typeof fetch;
}

const CODE_TTL = 10 * 60; // seconds
const RESEND_AFTER = 60; // seconds
const MAX_TRIES = 5;
const SESSION_DAYS = 30;
const LIST_TTL_MS = 5 * 60 * 1000;

function sessionSecret(env: AuthEnv) {
  return env.SESSION_SECRET || (env.MEMBERS_KEY ? `session:${env.MEMBERS_KEY}` : "");
}

export const normEmail = (e: unknown) => String(e ?? "").trim().toLowerCase();
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

let cache: { at: number; emails: Set<string> } | null = null;

export async function callMembers(env: AuthEnv, payload: Record<string, unknown>): Promise<any> {
  const f = env.FETCH ?? fetch.bind(globalThis);
  const res = await f(String(env.MEMBERS_URL ?? "").trim(), {
    method: "POST",
    headers: { "content-type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ key: String(env.MEMBERS_KEY ?? "").trim(), ...payload }),
    redirect: "follow",
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || json?.ok !== true) throw new Error(`members service: ${json?.error ?? res.status}`);
  return json;
}

export async function acceptedMembers(env: AuthEnv, fresh = false): Promise<Set<string>> {
  if (!fresh && cache && Date.now() - cache.at < LIST_TTL_MS) return cache.emails;
  const json = await callMembers(env, { action: "members" });
  const emails = new Set<string>((json.emails ?? []).map(normEmail).filter((e: string) => EMAIL.test(e)));
  cache = { at: Date.now(), emails };
  return emails;
}

export function _resetMemberCache() {
  cache = null;
}

async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return b64url(new Uint8Array(d));
}

function b64url(bytes: Uint8Array) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(secret: string, data: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data))));
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Step 1: email in, code out by email. Always answers the same way, so it doesn't reveal who is a member.
export async function startSignIn(env: AuthEnv, rawEmail: unknown): Promise<{ status: number; body: any }> {
  const email = normEmail(rawEmail);
  if (!EMAIL.test(email)) return { status: 400, body: { error: "Please enter a valid email address." } };
  const generic = { status: 200, body: { ok: true, message: "If this email belongs to a member, a sign-in code is on its way." } };

  const members = await acceptedMembers(env, true);
  if (!members.has(email)) return generic;

  const last = await env.KV.get(`sent:${email}`);
  if (last) return generic; // one code per minute
  if ((await env.KV.get(`bounced:${email}`)) !== null) {
    console.log("not sending a code to a bounced address", email);
    return generic;
  }

  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
  await env.KV.put(`code:${email}`, JSON.stringify({ hash: await sha256(code), tries: 0 }), { expirationTtl: CODE_TTL });
  await env.KV.put(`sent:${email}`, "1", { expirationTtl: RESEND_AFTER });
  await sendCode(env, email, code);
  return generic;
}

export function codeEmail(code: string) {
  const subject = `Your Elitinerary sign-in code: ${code}`;
  const text =
    `Hi,\n\nYour code to sign in to Elitinerary is:\n\n    ${code}\n\n` +
    `It works for 10 minutes. If you didn't ask for it, you can ignore this email.\n\n` +
    `Rick & Caroline\n--\nElitinerary is a private, non-profit initiative for friends and family. ` +
    `Disclaimer: https://elitinerary.com/disclaimer.html`;
  const html =
    `<p>Hi,</p><p>Your code to sign in to Elitinerary is:</p>` +
    `<p style="font-size:24px;font-weight:bold;letter-spacing:4px">${code}</p>` +
    `<p>It works for 10 minutes. If you didn't ask for it, you can ignore this email.</p>` +
    `<p>Rick &amp; Caroline<br>Elitinerary is a private, non-profit initiative for friends and family. ` +
    `<a href="https://elitinerary.com/disclaimer.html">Disclaimer</a></p>`;
  return { subject, text, html };
}

// Brevo first (better delivery), the Apps Script (Gmail) as fallback.
async function sendCode(env: AuthEnv, email: string, code: string) {
  const key = String(env.BREVO_API_KEY ?? "").trim();
  if (key) {
    try {
      const from = String(env.MAIL_FROM || "members@elitinerary.com").trim();
      const m = codeEmail(code);
      const f = env.FETCH ?? fetch.bind(globalThis);
      const res = await f("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", "api-key": key },
        body: JSON.stringify({
          sender: { name: "Elitinerary", email: from },
          replyTo: { email: from, name: "Elitinerary" },
          to: [{ email }],
          subject: m.subject,
          textContent: m.text,
          htmlContent: m.html,
          tags: ["sign-in-code"],
        }),
      });
      if (res.ok) return;
      console.error("brevo send failed", res.status, (await res.text()).slice(0, 200));
    } catch (e) {
      console.error("brevo send failed", e);
    }
  }
  await callMembers(env, { action: "sendCode", email, code });
}

// Step 2: email + code in, session token out.
export async function verifySignIn(env: AuthEnv, rawEmail: unknown, rawCode: unknown): Promise<{ status: number; body: any }> {
  const email = normEmail(rawEmail);
  const code = String(rawCode ?? "").replace(/\D/g, "");
  const wrong = { status: 401, body: { error: "That code is not right or has expired. Request a new one." } };
  const stored = await env.KV.get(`code:${email}`);
  if (!stored || code.length !== 6) return wrong;
  const rec = JSON.parse(stored) as { hash: string; tries: number };
  if (rec.tries >= MAX_TRIES) {
    await env.KV.delete(`code:${email}`);
    return wrong;
  }
  if (!safeEqual(rec.hash, await sha256(code))) {
    await env.KV.put(`code:${email}`, JSON.stringify({ ...rec, tries: rec.tries + 1 }), { expirationTtl: CODE_TTL });
    return wrong;
  }
  await env.KV.delete(`code:${email}`);
  if (!(await acceptedMembers(env, true)).has(email)) return wrong;
  const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ e: email, exp })));
  const secret = sessionSecret(env);
  if (!secret) throw new Error("no session secret configured");
  const token = `${payload}.${await hmac(secret, payload)}`;
  return { status: 200, body: { ok: true, token, email } };
}

// For /plan: returns the member's email, or null if the token is invalid, expired, or they're no longer a member.
export async function memberFromToken(env: AuthEnv, authHeader: string | null): Promise<string | null> {
  const token = authHeader?.match(/^Bearer\s+(.+)$/i)?.[1] ?? "";
  const [payload, sig] = token.split(".");
  const secret = sessionSecret(env);
  if (!payload || !sig || !secret) return null;
  if (!safeEqual(sig, await hmac(secret, payload))) return null;
  let data: { e?: string; exp?: number };
  try {
    data = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    return null;
  }
  if (!data.e || !data.exp || data.exp < Date.now() / 1000) return null;
  return (await acceptedMembers(env)).has(data.e) ? data.e : null;
}
